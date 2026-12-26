// Plugin esbuild: încorporează WASM-ul criptografic Matrix (matrix-sdk-crypto-wasm, ~5 MB) direct în bundle,
// ca binarele (Node SEA) și bundle-ul .mjs să nu depindă de node_modules sau de un fișier .wasm separat.
// Înlocuiește importul pachetului cu un modul virtual care instanțiază sincron WASM-ul din base64.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const PKG = '@matrix-org/matrix-sdk-crypto-wasm';

export function matrixWasmPlugin() {
  return {
    name: 'matrix-wasm-embed',
    setup(build) {
      const require = createRequire(import.meta.url);
      const root = path.dirname(require.resolve(PKG)); // .../matrix-sdk-crypto-wasm/node.cjs
      const bindingsJs = path.join(root, 'pkg', 'matrix_sdk_crypto_wasm_bg.js');
      const wasm = readFileSync(path.join(root, 'pkg', 'matrix_sdk_crypto_wasm_bg.wasm'));

      build.onResolve({ filter: /^@matrix-org\/matrix-sdk-crypto-wasm$/ }, () => ({ path: PKG, namespace: 'hh-matrix-wasm' }));
      build.onLoad({ filter: /.*/, namespace: 'hh-matrix-wasm' }, () => ({
        resolveDir: root,
        loader: 'js',
        contents: `
import * as bindings from ${JSON.stringify(bindingsJs)};
export * from ${JSON.stringify(bindingsJs)};
const bytes = Uint8Array.from(Buffer.from(${JSON.stringify(wasm.toString('base64'))}, 'base64'));
const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), { './matrix_sdk_crypto_wasm_bg.js': bindings });
bindings.__wbg_set_wasm(instance.exports);
instance.exports.__wbindgen_start();
export const initAsync = async () => {};
`,
      }));
    },
  };
}
