import { keccak256, toHex } from 'viem'

export type CowAppDataDocument = {
  appCode: string
  metadata: {
    orderClass: { orderClass: 'market' }
    quote: { slippageBips: number }
  }
  version: string
}

/** Stable appData JSON. Key order is part of the signed hash. */
export function buildCowAppData(slippageBips: number): { document: string; hash: `0x${string}` } {
  const payload: CowAppDataDocument = {
    appCode: 'grindurus',
    metadata: {
      orderClass: { orderClass: 'market' },
      quote: { slippageBips },
    },
    version: '1.3.0',
  }
  const document = JSON.stringify(payload)
  return { document, hash: keccak256(toHex(document)) }
}
