# Vendored code (server side)

`hash-wasm/blake2b.umd.min.js` and `hash-wasm/LICENSE` are copied unchanged from
[hash-wasm](https://www.npmjs.com/package/hash-wasm) 4.13.0 (MIT, © Dani Biro), so the app still
needs no `npm install`. The package checked against npm's published integrity:
`sha512-GrWl7wsV46fKIXQZB5ebskLZLAmKL6d9RS0fspCxDeQyjoNu1AfTJTMLPOJyfzaQm0ldFiwFN21/w+sE/kgEFQ==`.

It gives the 20-byte BLAKE2b that photoSort uses (Python `hashlib.blake2b(digest_size=20)`),
which Node's own crypto does not offer, in WebAssembly, about 40 times faster than plain JavaScript.
