import { getAddress, type Address } from 'viem'
import { isNativeEvmAsset } from '../evm/knownAssets'

/** CoW Protocol production settlement. Same address on supported EVM chains. */
export const COW_SETTLEMENT_ADDRESS = '0x9008D19f58AAbD9eD0D60971565AA8510560ab41' as const

/** CoW Protocol production vault relayer. ERC-20 sells approve this spender. */
export const COW_VAULT_RELAYER_ADDRESS = '0xC92E8bdf79f0507f65a392b0ab4667716BFE0110' as const

/** CoW native-token marker. Buys of ETH use this address; sells of ETH go through EthFlow. */
export const COW_NATIVE_TOKEN = '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE' as const

/** CoW Protocol production EthFlow. Native ETH sells call this payable contract. */
export const COW_ETH_FLOW_ADDRESS = '0xbA3cB449bD2B4ADddBc894D8697F5170800EAdeC' as const

/** Contract-side EthFlow orders never expire; user validTo lives in EthFlow storage. */
export const COW_ETH_FLOW_VALID_TO = 0xffffffff

const WRAPPED_NATIVE_BY_CHAIN_ID: Record<number, Address> = {
  1: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
  8453: '0x4200000000000000000000000000000000000006',
  42161: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1',
  11155111: '0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14',
}

export const COW_ETH_FLOW_ABI = [
  {
    type: 'function',
    name: 'createOrder',
    stateMutability: 'payable',
    inputs: [
      {
        name: 'order',
        type: 'tuple',
        components: [
          { name: 'buyToken', type: 'address' },
          { name: 'receiver', type: 'address' },
          { name: 'sellAmount', type: 'uint256' },
          { name: 'buyAmount', type: 'uint256' },
          { name: 'appData', type: 'bytes32' },
          { name: 'feeAmount', type: 'uint256' },
          { name: 'validTo', type: 'uint32' },
          { name: 'partiallyFillable', type: 'bool' },
          { name: 'quoteId', type: 'int64' },
        ],
      },
    ],
    outputs: [{ name: 'orderHash', type: 'bytes32' }],
  },
] as const

const COW_API_ORIGIN = 'https://api.cow.fi'

const COW_NETWORK_BY_CHAIN_ID: Record<number, string> = {
  1: 'mainnet',
  8453: 'base',
  42161: 'arbitrum_one',
  11155111: 'sepolia',
}

const COW_EXPLORER_BY_CHAIN_ID: Record<number, string> = {
  1: 'https://explorer.cow.fi/orders',
  8453: 'https://explorer.cow.fi/base/orders',
  42161: 'https://explorer.cow.fi/arb1/orders',
  11155111: 'https://explorer.cow.fi/sepolia/orders',
}

export const COW_QUOTE_OWNER_PLACEHOLDER = '0x0000000000000000000000000000000000000001' as const

export const COW_ORDER_TYPES = {
  Order: [
    { name: 'sellToken', type: 'address' },
    { name: 'buyToken', type: 'address' },
    { name: 'receiver', type: 'address' },
    { name: 'sellAmount', type: 'uint256' },
    { name: 'buyAmount', type: 'uint256' },
    { name: 'validTo', type: 'uint32' },
    { name: 'appData', type: 'bytes32' },
    { name: 'feeAmount', type: 'uint256' },
    { name: 'kind', type: 'string' },
    { name: 'partiallyFillable', type: 'bool' },
    { name: 'sellTokenBalance', type: 'string' },
    { name: 'buyTokenBalance', type: 'string' },
  ],
} as const

export function cowApiBase(chainId: number): string | null {
  const network = COW_NETWORK_BY_CHAIN_ID[chainId]
  return network ? `${COW_API_ORIGIN}/${network}` : null
}

export function isCowChainSupported(chainId: number): boolean {
  return cowApiBase(chainId) !== null
}

export function cowExplorerOrderUrl(chainId: number, orderUid: string): string | null {
  const base = COW_EXPLORER_BY_CHAIN_ID[chainId]
  return base ? `${base}/${orderUid}` : null
}

export function cowEip712Domain(chainId: number) {
  return {
    name: 'Gnosis Protocol',
    version: 'v2',
    chainId,
    verifyingContract: COW_SETTLEMENT_ADDRESS,
  } as const
}

/** Map a GRAI asset address to the CoW sell/buy token. Native ETH uses the CoW marker. */
export function toCowTokenAddress(assetAddress: string): Address {
  if (isNativeEvmAsset(assetAddress)) return COW_NATIVE_TOKEN
  return getAddress(assetAddress)
}

export function isCowNativeSell(assetAddress: string): boolean {
  return isNativeEvmAsset(assetAddress) || assetAddress.toLowerCase() === COW_NATIVE_TOKEN.toLowerCase()
}

export function cowWrappedNativeAddress(chainId: number): Address | null {
  return WRAPPED_NATIVE_BY_CHAIN_ID[chainId] ?? null
}
