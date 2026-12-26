/**
 * Încărcarea matrix-sdk-crypto-wasm (Olm/Megolm în WebAssembly, fără addon-uri
 * native, deci merge identic în Node normal, în binarele SEA și pe Enhance).
 * Într-un bundle (esbuild) specificatorul de mai jos e înlocuit de un modul
 * care are WASM-ul încorporat — vezi scripts/matrix-wasm-plugin.mjs.
 */

let cached = null;

export async function loadWasm() {
  if (!cached) cached = await import('@matrix-org/matrix-sdk-crypto-wasm');
  return cached;
}
