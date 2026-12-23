import { parseAbi } from 'viem'
export const vaultAbi = parseAbi([
  'function exitBps() view returns(uint16)',
  'function nextIndex() view returns(uint32)',
  'function root() view returns(uint256)',
  'function nullifierCount() view returns(uint32)',
  'function readNotes(uint32 offset,uint32 count) view returns(uint256[] commitments,bytes[] encrypted)',
  'function readNullifiers(uint32 offset,uint32 count) view returns(uint256[])',
  'function transact(uint256[2] a,uint256[2][2] b,uint256[2] c,uint256[9] signals,bytes changeData,bytes recipientData) payable',
  'event NoteAdded(uint32 indexed index,uint256 indexed commitment,bytes encryptedNote)',
  'event NullifierSpent(uint256 indexed nullifier)',
  'event Deposited(address indexed from,uint256 amount)',
  'event Withdrawn(address indexed to,uint256 amount)',
  'event ExitPaid(uint256 gross,uint256 fee,uint256 net)',
])
