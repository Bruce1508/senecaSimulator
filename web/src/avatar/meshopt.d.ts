/** The part of three's bundled meshoptimizer simplifier (MIT) the avatar uses; @types/three does not declare it. */
declare module "three/addons/libs/meshopt_simplifier.module.js" {
  export const MeshoptSimplifier: {
    readonly ready: Promise<void>;
    simplifyWithAttributes(
      indices: Uint32Array,
      positions: Float32Array,
      positionsStride: number,
      attributes: Float32Array,
      attributesStride: number,
      weights: number[],
      lock: Uint8Array | null,
      targetIndexCount: number,
      targetError: number,
      flags?: ("LockBorder" | "Sparse" | "ErrorAbsolute" | "Prune" | "Regularize" | "Permissive")[],
    ): [Uint32Array, number];
  };
}
