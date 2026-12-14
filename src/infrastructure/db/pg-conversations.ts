import { Kysely, sql } from 'kysely';
import {
  ConversationRepository,
  ConversationSummary,
  StoredMessage,
} from '../../application/ports';
import { Database } from './database';

export class PgConversations implements ConversationRepository {
  constructor(private readonly db: Kysely<Database>) {}

  async create(title: string): Promise<string> {
    const { rows } = await sql<{
      id: string;
    }>`INSERT INTO conversations (title) VALUES (${title}) RETURNING id`.execute(this.db);
    return (rows[0] as { id: string }).id;
  }

  async exists(id: string): Promise<boolean> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return false;
    const { rows } = await sql`SELECT 1 FROM conversations WHERE id = ${id}`.execute(this.db);
    return rows.length === 1;
  }

  async append(
    conversationId: string,
    m: Omit<StoredMessage, 'id' | 'createdAt'>,
  ): Promise<number> {
    const { rows } = await sql<{ id: number }>`
      INSERT INTO messages (conversation_id, role, content, grounded, trace)
      VALUES (${conversationId}, ${m.role}, ${m.content}, ${m.grounded},
              ${m.trace === null ? null : JSON.stringify(m.trace)}::jsonb)
      RETURNING id`.execute(this.db);
    return (rows[0] as { id: number }).id;
  }

  async history(conversationId: string): Promise<StoredMessage[]> {
    const { rows } = await sql<StoredMessage>`
      SELECT id, role, content, grounded, trace,
             to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt"
        FROM messages WHERE conversation_id = ${conversationId} ORDER BY id`.execute(this.db);
    return rows;
  }

  async list(limit: number): Promise<ConversationSummary[]> {
    const { rows } = await sql<ConversationSummary>`
      SELECT c.id, c.title, count(m.id)::int AS messages,
             to_char(c.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "updatedAt"
        FROM conversations c LEFT JOIN messages m ON m.conversation_id = c.id
       GROUP BY c.id ORDER BY c.updated_at DESC LIMIT ${limit}`.execute(this.db);
    return rows;
  }
}
