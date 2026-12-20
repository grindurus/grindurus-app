import { concat, encodePacked, getAddress, hashTypedData, type Address, type Hex } from 'viem'
import {
  COW_ETH_FLOW_ADDRESS,
  COW_ETH_FLOW_VALID_TO,
  COW_ORDER_TYPES,
  cowEip712Domain,
  cowWrappedNativeAddress,
} from './config'

export type CowEthFlowOrder = {
  buyToken: Address
  receiver: Address
  sellAmount: bigint
  buyAmount: bigint
  appData: Hex
  feeAmount: bigint
  validTo: number
  partiallyFillable: false
  quoteId: bigint
}

export function buildCowEthFlowOrder(params: {
  buyToken: string
  receiver: Address
  sellAmount: bigint
  buyAmount: bigint
  appDataHash: Hex
  validTo: number
  quoteId: number
}): CowEthFlowOrder {
  if (params.receiver === '0x0000000000000000000000000000000000000000') {
    throw new Error('EthFlow receiver must be the wallet address')
  }
  return {
    buyToken: getAddress(params.buyToken),
    receiver: params.receiver,
    sellAmount: params.sellAmount,
    buyAmount: params.buyAmount,
    appData: params.appDataHash,
    feeAmount: 0n,
    validTo: params.validTo,
    partiallyFillable: false,
    quoteId: BigInt(params.quoteId),
  }
}

/** UID of the EthFlow-owned settlement order created by `createOrder`. */
export function cowEthFlowOrderUid(chainId: number, order: CowEthFlowOrder): Hex {
  const wrappedNative = cowWrappedNativeAddress(chainId)
  if (!wrappedNative) throw new Error('CoW EthFlow is unavailable on this network')

  const digest = hashTypedData({
    domain: cowEip712Domain(chainId),
    types: COW_ORDER_TYPES,
    primaryType: 'Order',
    message: {
      sellToken: wrappedNative,
      buyToken: order.buyToken,
      receiver: order.receiver,
      sellAmount: order.sellAmount,
      buyAmount: order.buyAmount,
      validTo: COW_ETH_FLOW_VALID_TO,
      appData: order.appData,
      feeAmount: order.feeAmount,
      kind: 'sell',
      partiallyFillable: order.partiallyFillable,
      sellTokenBalance: 'erc20',
      buyTokenBalance: 'erc20',
    },
  })

  return concat([
    digest,
    COW_ETH_FLOW_ADDRESS,
    encodePacked(['uint32'], [COW_ETH_FLOW_VALID_TO]),
  ])
}
