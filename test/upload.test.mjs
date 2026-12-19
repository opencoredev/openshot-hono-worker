// Run with bun test test/upload.test.mjs. Use the real router and SQLite migrations.
import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import app from "../src/worker/index.tsx";

for (const method of ["POST", "PUT"]) {
  test(`${method} upload collision keeps the original download and deletes only the loser`, async () => {
    using sql = new Database(":memory:");
    for (const file of ["0001_create_uploads.sql", "0002_add_video_support.sql"]) {
      sql.exec(await Bun.file(new URL(`../migrations/${file}`, import.meta.url)).text());
    }

    const objects = new Map();
    const deleted = [];
    const env = {
      UPLOAD_TOKEN: "fixture",
      DB: {
        prepare: (query) => ({
          bind: (...args) => ({
            run: () => ({ meta: { changes: sql.query(query).run(...args).changes } }),
            first: () => sql.query(query).get(...args),
          }),
        }),
      },
      BUCKET: {
        async put(key, stream) {
          objects.set(key, await new Response(stream).text());
        },
        get: (key) => objects.has(key) && { body: objects.get(key), writeHttpMetadata() {} },
        delete(key) {
          deleted.push(key);
          objects.delete(key);
        },
      },
    };

    const upload = (text) => {
      const form = new FormData();
      form.set("file", new File([text], "image.png", { type: "image/png" }));
      return app.request(
        "/api/upload",
        {
          method,
          headers: { Authorization: `Bearer ${env.UPLOAD_TOKEN}`, "X-Filename": "image.png" },
          body: method === "POST" ? form : text,
        },
        env,
      );
    };

    const first = "ab123456-1122-4522-8456-000000000001";
    const second = "ab123456-3344-4678-8111-000000000002";
    using uuid = spyOn(crypto, "randomUUID");
    uuid.mockReturnValueOnce(first).mockReturnValueOnce(second);
    const original = await upload("original");
    expect(original.status).toBe(201);
    const { id } = await original.json();
    expect(id).toBe("ab123456");
    expect((await upload("rejected")).status).toBe(409);

    const download = await app.request(`/api/media/${id}`, {}, env);
    expect(download.status).toBe(200);
    expect(await download.text()).toBe("original");
    expect(deleted).toEqual([`uploads/${second}`]);
    expect([...objects.keys()]).toEqual([`uploads/${first}`]);
  });
}
