import {
  getAddress,
  isAddressEqual,
  keccak256,
  parseAbi,
  zeroAddress,
  zeroHash,
  type PublicClient,
} from 'viem'
import { codeMatches, type Deployment } from './manifest.ts'

const identity = parseAbi([
  'function verifier() view returns(address)',
  'function verifierHash() view returns(bytes32)',
  'function asset() view returns(address)',
  'function assetHash() view returns(bytes32)',
  'function feeCollector() view returns(address)',
  'function collectorHash() view returns(bytes32)',
  'function initialExitBps() view returns(uint16)',
  'function deploymentChainId() view returns(uint256)',
  'function deployedBlock() view returns(uint256)',
  'function symbol() view returns(string)',
  'function decimals() view returns(uint8)',
  'function exitCollector() view returns(address)',
])
function check(cond: unknown): asserts cond {
  if (!cond) throw Error('The vault deployment could not be verified.')
}
type ReadClient = Pick<
  PublicClient,
  'getChainId' | 'getBlock' | 'getTransaction' | 'getTransactionReceipt' | 'getCode' | 'readContract'
>
export async function attest(client: ReadClient, v: Deployment) {
  const local = v.chainId === 31337
  check((await client.getChainId()) === v.chainId)
  const [receipt, transaction, block, finalized, latest] = await Promise.all([
    client.getTransactionReceipt({ hash: v.deploy }),
    client.getTransaction({ hash: v.deploy }),
    client.getBlock({ blockNumber: v.deployedBlock }),
    client.getBlock({ blockTag: local ? 'latest' : 'finalized' }),
    client.getBlock({ blockTag: 'latest' }),
  ])
  check(
    receipt.status === 'success' &&
      receipt.contractAddress &&
      isAddressEqual(v.address, receipt.contractAddress) &&
      receipt.transactionHash === v.deploy &&
      transaction.hash === v.deploy &&
      transaction.to === null &&
      transaction.blockHash === v.blockHash &&
      receipt.blockHash === v.blockHash &&
      block.hash === v.blockHash &&
      receipt.blockNumber === v.deployedBlock &&
      transaction.blockNumber === v.deployedBlock &&
      block.number === v.deployedBlock &&
      latest.number >= finalized.number &&
      finalized.number >= v.deployedBlock &&
      keccak256(transaction.input) === v.creationInputHash,
  )
  const at = latest.number
  const read = (functionName: (typeof identity)[number]['name'], address = v.address) =>
    client.readContract({ abi: identity, address, functionName, blockNumber: at })
  const bytecode = (address: typeof v.address) => client.getCode({ address, blockNumber: at })
  const [
    code,
    verifierCode,
    assetCode,
    collectorCode,
    verifier,
    verifierHash,
    asset,
    assetHash,
    collector,
    collectorHash,
    fee,
    chain,
    created,
    symbol,
    decimals,
    collectorSource,
  ] = await Promise.all([
    bytecode(v.address),
    bytecode(v.verifier),
    v.asset.address && bytecode(v.asset.address),
    v.feeCollector && bytecode(v.feeCollector),
    read('verifier'),
    read('verifierHash'),
    read('asset'),
    read('assetHash'),
    read('feeCollector'),
    read('collectorHash'),
    read('initialExitBps'),
    read('deploymentChainId'),
    read('deployedBlock'),
    v.asset.address && read('symbol', v.asset.address),
    v.asset.address && read('decimals', v.asset.address),
    v.feeCollector && read('exitCollector', v.feeCollector),
  ])
  check(
    codeMatches(code, v.runtimeHash) &&
      codeMatches(verifierCode, v.verifierHash) &&
      verifierHash === v.verifierHash &&
      getAddress(String(verifier)) === v.verifier &&
      chain === BigInt(v.chainId) &&
      fee === v.exitBps &&
      created === v.deployedBlock &&
      getAddress(String(asset)) === (v.asset.address ?? zeroAddress) &&
      assetHash === (v.asset.codeHash ?? zeroHash) &&
      getAddress(String(collector)) === (v.feeCollector ?? zeroAddress) &&
      collectorHash === (v.collectorHash ?? zeroHash),
  )
  if (v.asset.address)
    check(
      v.asset.codeHash &&
        codeMatches(assetCode, v.asset.codeHash) &&
        symbol === v.asset.symbol &&
        decimals === v.asset.decimals,
    )
  if (v.feeCollector)
    check(v.collectorHash && codeMatches(collectorCode, v.collectorHash) && collectorSource === v.address)
  check((await client.getBlock({ blockNumber: at })).hash === latest.hash)
}
