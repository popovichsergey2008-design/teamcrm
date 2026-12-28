import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'crypto';

/**
 * Шифрование «Доступов» (#5682). AES-256-GCM, свой ключ — выведен из серверного секрета
 * (HKDF, назначение «vault»), в базе его нет. К шифротексту привязаны компания, карточка и
 * поле: строку, переставленную из чужой карточки, сервер не расшифрует.
 */
@Injectable()
export class VaultCrypto {
  private readonly key: Buffer;

  constructor(config: ConfigService) {
    const secret = config.get<string>('VAULT_ENC_KEY') || config.get<string>('INTEGRATION_ENC_KEY') || config.getOrThrow<string>('JWT_ACCESS_SECRET');
    this.key = Buffer.from(hkdfSync('sha256', secret, 'qevo', 'vault:v1', 32));
  }

  seal(plain: string, tenantId: string, seal: string, field: 'password' | 'note'): string {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    c.setAAD(Buffer.from(`${tenantId}:${seal}:${field}`));
    const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return `v1.${Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64')}`;
  }

  open(payload: string, tenantId: string, seal: string, field: 'password' | 'note'): string {
    if (!payload.startsWith('v1.')) throw new Error('vault: неизвестная версия шифра');
    const raw = Buffer.from(payload.slice(3), 'base64');
    const d = createDecipheriv('aes-256-gcm', this.key, raw.subarray(0, 12), { authTagLength: 16 });
    d.setAAD(Buffer.from(`${tenantId}:${seal}:${field}`));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
  }
}
