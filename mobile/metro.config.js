// Learn more https://docs.expo.io/guides/customizing-metro
const { getDefaultConfig } = require('expo/metro-config')

/** @type {import('expo/metro-config').MetroConfig} */
const config = getDefaultConfig(__dirname)

// Allow expo-sqlite's wa-sqlite.wasm asset to bundle when running `expo start --web`.
config.resolver.assetExts.push('wasm')

// Required by expo-sqlite's SharedArrayBuffer worker on Expo web dev servers.
config.server.enhanceMiddleware = (middleware) => {
  return (req, res, next) => {
    res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless')
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
    return middleware(req, res, next)
  }
}

module.exports = config
