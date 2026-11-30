import { connectionTemplateHosts, sql, type Db } from "db";
import type { TemplateHostsRecord } from "../domain/template-hosts.js";

export interface TemplateHostsRepository {
  list(): Promise<Map<string, TemplateHostsRecord>>;
  put(templateId: string, record: TemplateHostsRecord): Promise<void>;
}

export function createTemplateHostsRepository(db: Db): TemplateHostsRepository {
  return {
    async list() {
      const rows = await db.select().from(connectionTemplateHosts);
      return new Map(
        rows.map((r) => [
          r.templateId,
          { hosts: r.hosts, droppedHosts: r.droppedHosts },
        ]),
      );
    },

    async put(templateId, record) {
      await db
        .insert(connectionTemplateHosts)
        .values({ templateId, ...record })
        .onConflictDoUpdate({
          target: connectionTemplateHosts.templateId,
          set: {
            hosts: record.hosts,
            droppedHosts: record.droppedHosts,
            updatedAt: sql`now()`,
          },
        });
    },
  };
}
