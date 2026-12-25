import { describe, expect, it } from 'vitest'
import { hasUrlCredentials, readUrlBasicCredentials } from './auth-session'

describe('URL Basic Auth 辅助函数', () => {
  it('解析并解码显式 URL 凭据（含特殊字符）', () => {
    expect(readUrlBasicCredentials(['http://alice:p%40ss%3A1@example.test:9091/'])).toEqual({
      username: 'alice',
      password: 'p@ss:1',
    })
  })

  it('回退读取第二来源（如 document.URL）并支持空密码', () => {
    expect(readUrlBasicCredentials(['http://example.test:9091/', 'http://only-user@example.test:9091/'])).toEqual({
      username: 'only-user',
      password: '',
    })
  })

  it('无凭据或非法 URL 返回 undefined', () => {
    expect(readUrlBasicCredentials(['http://example.test:9091/', 'not-a-url', undefined])).toBeUndefined()
  })

  it('非法百分号编码回退原值而不抛异常', () => {
    expect(readUrlBasicCredentials(['http://user%E0%A4%A:pass%ZZ@example.test/'])).toEqual({
      username: 'user%E0%A4%A',
      password: 'pass%ZZ',
    })
  })

  it('hasUrlCredentials 同时识别显式凭据与探针检测到的隐藏凭据', () => {
    expect(hasUrlCredentials(['http://alice:secret@example.test/'], () => false)).toBe(true)
    expect(hasUrlCredentials(['http://example.test/'], () => true)).toBe(true)
    expect(hasUrlCredentials(['http://example.test/'], () => false)).toBe(false)
    expect(hasUrlCredentials(['http://example.test/'], () => { throw new Error('boom') })).toBe(false)
  })
})
