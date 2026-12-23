import { groth16 } from 'snarkjs'
import { provingAssets } from './proving-assets'
import { prepare, type VaultRequest, type VaultProof } from './model'

// One dedicated worker per proof. No request data is sent to the asset host or included in errors.
self.onmessage = async ({ data }: MessageEvent<VaultRequest>) => {
  try {
    const { witness, signals } = prepare(data)
    const { wasm, zkey, vkey } = await provingAssets()
    const { proof, publicSignals } = await groth16.fullProve(witness, wasm, zkey, undefined, undefined, {
      singleThread: true,
    })
    if (
      publicSignals.length !== signals.length ||
      !publicSignals.every((s, i) => s === String(signals[i])) ||
      !(await groth16.verify(vkey, publicSignals, proof))
    )
      throw Error()
    self.postMessage({
      signals,
      a: [BigInt(proof.pi_a[0]), BigInt(proof.pi_a[1])],
      b: [
        [BigInt(proof.pi_b[0][1]), BigInt(proof.pi_b[0][0])],
        [BigInt(proof.pi_b[1][1]), BigInt(proof.pi_b[1][0])],
      ],
      c: [BigInt(proof.pi_c[0]), BigInt(proof.pi_c[1])],
    } satisfies VaultProof)
  } catch {
    self.postMessage(null)
  }
}
