// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

/// @dev Minimal ABI for the single-pool Montra Launch router.
interface ILaunchRouter {
    struct PoolKey {
        address currency0;
        address currency1;
        uint24 fee;
        int24 tickSpacing;
        address hooks;
    }

    struct SwapExactIn {
        PoolKey key;
        bool zeroForOne;
        uint128 amountIn;
        uint128 minAmountOut;
        address recipient;
        uint256 deadline;
    }

    function swapExactIn(SwapExactIn calldata swap) external payable returns (uint256 amountOut);
}

interface ILaunchToken {
    function poolId() external view returns (bytes32);
    function hook() external view returns (address);
    function balanceOf(address account) external view returns (uint256);
    function totalSupply() external view returns (uint256);
    function burn(uint256 amount) external;
}

interface IExitPolicy {
    function setExitBps(uint16 rate) external;
}

/// @notice Collects protocol revenue only. No custody, accounting or approvals for users' notes.
/// @dev Market activation is permanent. The buyback wallet selects the market and supplies the quote floor.
contract FeeBurner {
    error InvalidConfiguration();
    error Unauthorized();
    error InvalidAmount();
    error InvalidBatch();
    error InvalidDeadline();
    error InsufficientBudget();
    error UnexpectedOutput();
    error InvalidBurn();
    error PaymentFailed();
    error Reentrancy();

    event ExitFeeReceived(uint256 buybackWei, uint256 residualWei);
    event BuilderRevenueReceived(bytes32 indexed batchId, uint256 buybackWei);
    event ResidualPaid(address indexed recipient, uint256 amountWei);
    event BoughtAndBurned(uint256 exitWei, uint256 builderWei, uint256 tokensBurned);

    address public immutable exitCollector;
    event WalletsChanged(address indexed treasury, address indexed keeper, address indexed settler);
    event AdminChanged(address indexed admin);
    address public admin;
    uint256 public revision;
    address public builderSettler;
    address public keeper;
    address payable public residualRecipient;
    event MarketActivated(address indexed router, address indexed token, bytes32 poolId);
    ILaunchRouter public router;
    ILaunchToken public token;
    ILaunchRouter.PoolKey private pool;

    uint256 public exitBudget;
    uint256 public builderBudget;
    uint256 public residualDue;
    uint256 public totalBurned;
    mapping(bytes32 => bool) public settled;
    bool private oddExitTotal;
    bool private locked;

    modifier nonReentrant() {
        if (locked) revert Reentrancy();
        locked = true;
        _;
        locked = false;
    }

    constructor(
        address exitCollector_,
        address builderSettler_,
        address keeper_,
        address payable residualRecipient_,
        ILaunchRouter router_,
        ILaunchRouter.PoolKey memory pool_
    ) {
        if (
            exitCollector_ == address(0) || builderSettler_ == address(0) || keeper_ == address(0)
                || residualRecipient_ == address(0)
        ) revert InvalidConfiguration();
        exitCollector = exitCollector_;
        admin = residualRecipient_;
        emit AdminChanged(admin);
        emit WalletsChanged(residualRecipient_, keeper_, builderSettler_);
        builderSettler = builderSettler_;
        keeper = keeper_;
        residualRecipient = residualRecipient_;

        if (address(router_) == address(0)) {
            if (
                pool_.currency0 != address(0) || pool_.currency1 != address(0) || pool_.fee != 0
                    || pool_.tickSpacing != 0 || pool_.hooks != address(0) || keeper_ == residualRecipient_
            ) {
                revert InvalidConfiguration();
            }
        } else {
            _activate(router_, pool_);
        }
    }

    /// @notice Update operating roles and BNB pricing in one signed transaction.
    /// A new treasury receives any unpaid residual. Buyback budgets cannot be withdrawn.
    function configure(
        uint256 expectedRevision,
        uint16 rate,
        address payable treasury,
        address buyback,
        address settler,
        address nextAdmin
    ) external nonReentrant {
        if (msg.sender != admin) revert Unauthorized();
        if (
            revision != expectedRevision || rate >= 10_000 || exitCollector.code.length == 0 || !_validWallet(treasury)
                || !_validWallet(buyback) || !_validWallet(settler) || !_validWallet(nextAdmin) || treasury == buyback
                || treasury == settler || buyback == settler
        ) revert InvalidConfiguration();
        ++revision;
        IExitPolicy(exitCollector).setExitBps(rate);
        residualRecipient = treasury;
        keeper = buyback;
        builderSettler = settler;
        emit WalletsChanged(treasury, buyback, settler);
        if (nextAdmin != admin) {
            admin = nextAdmin;
            emit AdminChanged(nextAdmin);
        }
    }

    function _validWallet(address wallet) private view returns (bool) {
        return wallet != address(0) && wallet != address(this) && wallet != exitCollector;
    }

    /// @notice The buyback wallet selects the market once after token launch.
    function activateMarket(ILaunchRouter router_, ILaunchRouter.PoolKey calldata pool_) external nonReentrant {
        if (msg.sender != keeper) revert Unauthorized();
        _activate(router_, pool_);
    }

    function _activate(ILaunchRouter router_, ILaunchRouter.PoolKey memory pool_) private {
        ILaunchToken token_ = ILaunchToken(pool_.currency1);
        if (
            address(router) != address(0) || address(router_).code.length == 0 || pool_.currency0 != address(0)
                || pool_.currency1.code.length == 0 || pool_.hooks.code.length == 0 || token_.hook() != pool_.hooks
                || token_.poolId() != keccak256(abi.encode(pool_))
        ) {
            revert InvalidConfiguration();
        }
        router = router_;
        token = token_;
        pool = pool_;
        emit MarketActivated(address(router_), address(token_), keccak256(abi.encode(pool_)));
    }

    /// @notice Accept only an already assessed BNB fee, never the gross withdrawal.
    function collectExitFee() external payable nonReentrant {
        if (msg.sender != exitCollector) revert Unauthorized();
        if (msg.value == 0) revert InvalidAmount();

        // Carry the half-wei across payments. The first unmatched wei funds a buyback.
        uint256 burnShare = msg.value / 2;
        if (msg.value % 2 == 1) {
            if (!oddExitTotal) ++burnShare;
            oddExitTotal = !oddExitTotal;
        }
        exitBudget += burnShare;
        residualDue += msg.value - burnShare;
        emit ExitFeeReceived(burnShare, msg.value - burnShare);
    }

    /// @notice Credit all converted builder proceeds. A batch ID identifies a settlement manifest.
    /// @dev The external claim, conversion, and bridge must be reconciled separately.
    function settleBuilder(bytes32 batchId) external payable nonReentrant {
        if (msg.sender != builderSettler) revert Unauthorized();
        if (msg.value == 0) revert InvalidAmount();
        if (batchId == bytes32(0) || settled[batchId]) revert InvalidBatch();
        settled[batchId] = true;
        builderBudget += msg.value;
        emit BuilderRevenueReceived(batchId, msg.value);
    }

    /// @notice Anyone can trigger payout. The recipient and the amount cannot be redirected.
    function payResidual() external nonReentrant {
        uint256 amount = residualDue;
        if (amount == 0) revert InvalidAmount();
        residualDue = 0;
        emit ResidualPaid(residualRecipient, amount);
        (bool ok,) = residualRecipient.call{value: amount}("");
        if (!ok) revert PaymentFailed();
    }

    /// @notice Trade only recorded budgets into the fixed native pair, then destroy the acquired tokens.
    /// @dev The keeper supplies a short-lived, nonzero floor from an independently checked quote.
    function buyAndBurn(uint128 exitWei, uint128 builderWei, uint128 minOut, uint256 deadline)
        external
        nonReentrant
        returns (uint256 bought)
    {
        if (msg.sender != keeper) revert Unauthorized();
        if (address(router) == address(0)) revert InvalidConfiguration();
        if (exitWei > type(uint128).max - builderWei) revert InvalidAmount();
        uint128 value = exitWei + builderWei;
        if (value == 0 || minOut == 0) revert InvalidAmount();
        if (deadline < block.timestamp || deadline > block.timestamp + 5 minutes) revert InvalidDeadline();
        if (exitWei > exitBudget || builderWei > builderBudget) revert InsufficientBudget();
        exitBudget -= exitWei;
        builderBudget -= builderWei;

        uint256 beforeBalance = token.balanceOf(address(this));
        uint256 beforeSupply = token.totalSupply();
        uint256 reported = router.swapExactIn{value: value}(
            ILaunchRouter.SwapExactIn({
                key: pool,
                zeroForOne: true,
                amountIn: value,
                minAmountOut: minOut,
                recipient: address(this),
                deadline: deadline
            })
        );
        bought = token.balanceOf(address(this)) - beforeBalance;
        if (bought < minOut || bought != reported || token.totalSupply() != beforeSupply) revert UnexpectedOutput();
        token.burn(bought);
        if (token.balanceOf(address(this)) != beforeBalance || token.totalSupply() != beforeSupply - bought) {
            revert InvalidBurn();
        }
        totalBurned += bought;
        emit BoughtAndBurned(exitWei, builderWei, bought);
    }
}
