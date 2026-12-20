-- Repeated planning/LLVM compilation dominates this maintenance function's cost.
-- Function-local configuration restores the caller's JIT setting on return.
ALTER FUNCTION public.maintain_asset_retention(bigint, bigint) SET jit TO off;
