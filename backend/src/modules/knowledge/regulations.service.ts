import { Injectable } from '@nestjs/common';
import { DbService } from '../../database/db.service';
import { plainText } from '../../common/text/question';
import { AppException } from '../../common/http/app-exception';
import { KnowledgeService } from './knowledge.service';
import { KnowledgeRepository } from './knowledge.repository';

/** Начало текста для списка: без разметки, картинок и повторённого заголовка. */
export function excerptOf(title: string, body: string): string {
  const text = plainText(body.replace(/!\[[^\]]*\]\([^)]*\)?/g, ' ').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1'))
    .replace(/^[ \t]*\|?[ \t:|-]{3,}$/gm, ' ').replace(/[ \t]*\|[ \t]*/g, ' ').replace(/^>[ \t]?/gm, '')
    .replace(/(\*\*|__|`)/g, '').replace(/\s+/g, ' ').trim();
  const own = title.trim();
  // заголовок целиком, а не начало слова: «Отпуск» не режет «Отпускные»
  const repeated = !!own && text.startsWith(own) && !/^[\p{L}\p{N}]/u.test(text.slice(own.length));
  return (repeated ? text.slice(own.length).trim() : text).slice(0, 200);
}

@Injectable()
export class RegulationsService {
  constructor(
    private readonly db: DbService,
    private readonly knowledge: KnowledgeService,
    private readonly kRepo: KnowledgeRepository,
  ) {}

  /** #5517 п. 11: выдержка — чистым текстом, без решёток и звёздочек разметки. */
  async list(tenantId: string) {
    const rows = await this.db.many<{ id: string; title: string; excerpt: string; updated_at: Date; is_system: boolean }>(
      `SELECT id, title, left(body, 400) AS excerpt, updated_at, is_system
         FROM regulations WHERE tenant_id=$1 ORDER BY is_system, updated_at DESC`,
      [tenantId],
    );
    return rows.map((r) => ({ ...r, excerpt: excerptOf(r.title, r.excerpt) }));
  }

  /**
   * Системный документ — справочник по продукту.
   *
   * Он приезжает вместе с системой и обновляется выкладкой, поэтому править и удалять
   * его в своей организации нельзя: правки всё равно затрёт следующая выкладка, а
   * человек будет уверен, что исправил.
   */
  private async assertOwnDocument(tenantId: string, id: string): Promise<void> {
    const row = await this.db.one<{ is_system: boolean }>(
      `SELECT is_system FROM regulations WHERE tenant_id=$1 AND id=$2`, [tenantId, id],
    );
    if (!row) throw AppException.notFound('Регламент не найден');
    if (row.is_system) {
      throw AppException.forbidden('Это справочник по системе — он обновляется вместе с CRM');
    }
  }

  get(tenantId: string, id: string) {
    return this.db.one(`SELECT * FROM regulations WHERE tenant_id=$1 AND id=$2`, [tenantId, id]);
  }

  async create(tenantId: string, userId: string, title: string, body: string) {
    const row = await this.db.one<{ id: string }>(
      `INSERT INTO regulations (tenant_id, title, body, created_by) VALUES ($1,$2,$3,$4) RETURNING id`,
      [tenantId, title.trim(), body, userId],
    );
    this.knowledge.enqueue(tenantId, 'regulation', row!.id);
    return { id: row!.id, title: title.trim() };
  }

  async update(tenantId: string, id: string, title: string, body: string) {
    await this.assertOwnDocument(tenantId, id);
    const row = await this.db.one(
      `UPDATE regulations SET title=$3, body=$4, updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING id`,
      [tenantId, id, title.trim(), body],
    );
    if (!row) throw AppException.notFound('Регламент не найден');
    this.knowledge.enqueue(tenantId, 'regulation', id);
    return { id, title: title.trim() };
  }

  async remove(tenantId: string, id: string) {
    await this.assertOwnDocument(tenantId, id);
    await this.kRepo.deleteBySource(tenantId, 'regulation', id);
    await this.db.query(`DELETE FROM regulations WHERE tenant_id=$1 AND id=$2`, [tenantId, id]);
    return { deleted: true };
  }
}
