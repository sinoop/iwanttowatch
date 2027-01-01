import { describe, expect, it } from 'vitest'
import {
  BackupCryptoError,
  LlmError,
  OnDeviceProvider,
  decryptBackup,
  diffShortlistAvailability,
  encryptBackup,
  isEncryptedBackup,
  isValidProviderId,
  tallyPassAndPlay,
} from '../src'

describe('Milestone 8 core helpers', () => {
  it('encrypts and decrypts backup JSON with PBKDF2 + XChaCha20-Poly1305 and rejects tampering/wrong passphrases', () => {
    const sampleExport = JSON.stringify({
      format: 'iwanttowatch-export',
      version: 1,
      entries: [{ tmdb_id: 550, reaction: 'loved', tags: ['great-ending'] }],
    })

    expect(isEncryptedBackup(sampleExport)).toBe(false)

    const encrypted = encryptBackup(sampleExport, 'my-secret-passphrase', { iterations: 2000 })
    expect(isEncryptedBackup(encrypted)).toBe(true)
    expect(encrypted).not.toContain('great-ending')

    const decrypted = decryptBackup(encrypted, 'my-secret-passphrase')
    expect(decrypted).toBe(sampleExport)

    // Wrong passphrase must fail MAC authentication
    expect(() => decryptBackup(encrypted, 'wrong-passphrase')).toThrow(BackupCryptoError)

    // Tampering with iterations (bound via AAD) must fail MAC authentication
    const tampered = JSON.parse(encrypted)
    tampered.iterations = 2001
    expect(() => decryptBackup(JSON.stringify(tampered), 'my-secret-passphrase')).toThrow(
      BackupCryptoError,
    )

    // Short passphrase rejected
    expect(() => encryptBackup(sampleExport, 'abc')).toThrow(BackupCryptoError)
  })

  it('ranks Pass-and-Play group votes with least-misery veto ordering and tie-breakers', () => {
    const candidates = [
      { tmdb_id: 1, title: 'Polarizing Hit', match: 95 },
      { tmdb_id: 2, title: 'Unanimous Favorite', match: 80 },
      { tmdb_id: 3, title: 'Safe Consensus', match: 88 },
      { tmdb_id: 4, title: 'Tie Break Higher Match', match: 90 },
    ]
    const votes = {
      Alex: { 1: 'yes', 2: 'yes', 3: 'maybe', 4: 'maybe' },
      Sam: { 1: 'yes', 2: 'yes', 3: 'maybe', 4: 'maybe' },
      Jo: { 1: 'no', 2: 'yes', 3: 'maybe', 4: 'maybe' },
    } as const

    const ranked = tallyPassAndPlay(candidates, votes)
    expect(ranked.map((r) => r.item.tmdb_id)).toEqual([2, 4, 3, 1])
    expect(ranked[0]?.vetoed).toBe(false)
    expect(ranked[0]?.yes).toEqual(['Alex', 'Sam', 'Jo'])
    expect(ranked[3]?.vetoed).toBe(true)
    expect(ranked[3]?.no).toEqual(['Jo'])
  })

  it('diffs shortlist availability cleanly without spamming on initial seed', () => {
    const initial = [
      { tmdb_id: 10, title: 'Kumbalangi Nights', providers: ['Prime Video'] },
      { tmdb_id: 20, title: 'Drishyam', providers: [] },
    ]
    const first = diffShortlistAvailability(null, initial)
    expect(first.alerts).toEqual([])
    expect(first.nextSnapshot['10']?.providers).toEqual(['Prime Video'])
    expect(first.nextSnapshot['20']?.providers).toEqual([])

    const second = diffShortlistAvailability(first.nextSnapshot, [
      { tmdb_id: 10, title: 'Kumbalangi Nights', providers: ['Prime Video', 'Netflix'] },
      { tmdb_id: 20, title: 'Drishyam', providers: ['JioHotstar'] },
      { tmdb_id: 30, title: 'Premam', providers: ['Netflix'] },
    ])
    expect(second.alerts).toEqual([
      { tmdb_id: 10, title: 'Kumbalangi Nights', newProviders: ['Netflix'] },
      { tmdb_id: 20, title: 'Drishyam', newProviders: ['JioHotstar'] },
      { tmdb_id: 30, title: 'Premam', newProviders: ['Netflix'] },
    ])

    // Re-running with same providers yields no duplicate alerts
    const third = diffShortlistAvailability(second.nextSnapshot, [
      { tmdb_id: 10, title: 'Kumbalangi Nights', providers: ['Prime Video', 'Netflix'] },
      { tmdb_id: 20, title: 'Drishyam', providers: ['JioHotstar'] },
      { tmdb_id: 30, title: 'Premam', providers: ['Netflix'] },
    ])
    expect(third.alerts).toEqual([])
  })

  it('supports OnDeviceProvider bridge when available and raises LlmError when unavailable', async () => {
    expect(isValidProviderId('on_device')).toBe(true)

    const ready = new OnDeviceProvider(
      {
        isAvailable: async () => ({ available: true, engine: 'Gemini Nano', model: 'gemini-nano' }),
        generate: async (_sys, user) => JSON.stringify({ echo: user }),
      },
      'gemini-nano',
    )
    expect(await ready.generate('sys', 'hello')).toBe('{"echo":"hello"}')

    const missing = new OnDeviceProvider({
      isAvailable: async () => ({
        available: false,
        engine: 'Gemini Nano',
        reason: 'AICore not installed',
      }),
      generate: async () => '',
    })
    await expect(missing.generate('sys', 'hello')).rejects.toThrow(LlmError)
  })
})
