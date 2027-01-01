import type { LlmGenerateOptions, OnDeviceLlmBridge, OnDeviceLlmStatus } from '@iwanttowatch/core'
import { NativeModules, Platform } from 'react-native'

interface NativeOnDeviceAiModule {
  isAvailable?: () => Promise<OnDeviceLlmStatus>
  generate?: (system: string, user: string, jsonReply: boolean) => Promise<string>
}

function getNativeModule(): NativeOnDeviceAiModule | null {
  const mod = (NativeModules as Record<string, unknown>).IwtOnDeviceAi as NativeOnDeviceAiModule | undefined
  return mod && typeof mod.generate === 'function' ? mod : null
}

/**
 * Platform bridge for optional on-device LLM runtimes (Android AICore / Gemini Nano
 * or iOS Apple Foundation Models). When the native OS AI module is absent on a device,
 * reports a clear status without breaking any core features.
 */
export const mobileOnDeviceLlm: OnDeviceLlmBridge = {
  async isAvailable(): Promise<OnDeviceLlmStatus> {
    const mod = getNativeModule()
    if (mod?.isAvailable) {
      try {
        return await mod.isAvailable()
      } catch (err) {
        return {
          available: false,
          engine: Platform.OS === 'ios' ? 'Apple Intelligence' : 'Gemini Nano (AICore)',
          reason: err instanceof Error ? err.message : String(err),
        }
      }
    }
    return {
      available: false,
      engine: Platform.OS === 'ios' ? 'Apple Intelligence' : 'Gemini Nano (AICore)',
      reason:
        Platform.OS === 'ios'
          ? 'Apple Foundation Models runtime is not exposed in this build. Use Gemini, Claude, or a local OpenAI-compatible runner below.'
          : 'Android AICore (Gemini Nano) is not installed or enabled on this device. You can still use Gemini, Claude, or a local phone LLM app via OpenAI-compatible below.',
    }
  },

  async generate(system: string, user: string, options?: LlmGenerateOptions): Promise<string> {
    const mod = getNativeModule()
    if (!mod?.generate) {
      throw new Error('On-device AI runtime is not available on this device.')
    }
    return mod.generate(system, user, Boolean(options?.jsonReply))
  },
}
