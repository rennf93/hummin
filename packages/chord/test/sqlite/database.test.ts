// Tests of the portable SQLite facade's shared rules (`src/sqlite/database.ts`): a bound limit (`BOUND_LIMIT`) limits
// the rows as `LIMIT ?` does, and SQLite compiles its statement once, where a bare `LIMIT ?` compiles at every run; a
// bound equality (`BOUND_EQUALS`) matches the rows `= ?` does, and its statement is compiled once too.

import { describe, expect, it } from "vitest";
import { BOUND_EQUALS, BOUND_LIMIT, type SqliteDatabase, type SqliteValue } from "../../src/sqlite/index.ts";
import { openNodeSqliteDatabase } from "../../src/sqlite/node.ts";
import { COUNTS_COMPILES, compileCounting } from "./helpers.ts";

const SELECT_BARE = "SELECT n FROM numbers WHERE n >= ? ORDER BY n LIMIT ?";
const SELECT_BOUND = `SELECT n FROM numbers WHERE n >= ? ORDER BY n ${BOUND_LIMIT}`;

/** `db` with a table of the numbers 0 to 9. */
async function numbers<D extends SqliteDatabase>(db: D): Promise<D> {
	await db.exec("CREATE TABLE numbers (n INTEGER PRIMARY KEY)");
	for (let n = 0; n < 10; n++) await db.run("INSERT INTO numbers VALUES (?)", n);
	return db;
}

describe("a bound limit", () => {
	it("limits the rows as LIMIT ? does, -1 for all", async () => {
		const db = await numbers(await openNodeSqliteDatabase(":memory:"));
		const rows = async (sql: string, limit: number) => (await db.all<{ n: number }>(sql, 4, limit)).map(({ n }) => n);
		expect(await rows(SELECT_BOUND, 2)).toEqual([4, 5]);
		expect(await rows(SELECT_BOUND, -1)).toEqual([4, 5, 6, 7, 8, 9]);
		expect(await rows(SELECT_BOUND, 0)).toEqual(await rows(SELECT_BARE, 0));
		await db.close();
	});

	// D83: SQLite's planner reads a bare `LIMIT ?`'s value, so each bind expires the statement and the next run
	// compiles it again (b1177's 11 µs against 0.9 µs a lookup). If a SQLite version stops doing either, this says so.
	it.skipIf(!COUNTS_COMPILES)(
		"is compiled once whatever the limit; a bare LIMIT ? compiles at every run (skipped where node:sqlite has no setAuthorizer)",
		async () => {
			const { db, compiles } = compileCounting();
			await numbers(db);
			const runs = async (sql: string): Promise<number> => {
				await db.all(sql, 0, 1);
				const before = compiles();
				for (const limit of [1, 1, 5, -1]) await db.all(sql, 0, limit);
				return compiles() - before;
			};
			expect(await runs(SELECT_BOUND)).toBe(0);
			expect(await runs(SELECT_BARE)).toBe(4);
			await db.close();
		},
	);
});

describe("a bound equality", () => {
	/** `db` with items 1 to 3 of kind "1" and item 4 of kind "2". */
	async function items<D extends SqliteDatabase>(db: D): Promise<D> {
		await db.exec("CREATE TABLE items (kind TEXT, n INTEGER, PRIMARY KEY (kind, n)) STRICT, WITHOUT ROWID");
		await db.exec("INSERT INTO items VALUES ('1', 1), ('1', 2), ('1', 3), ('2', 4)");
		return db;
	}
	const select = (column: string, equals: string) => `SELECT n FROM items WHERE ${column} ${equals} ORDER BY n`;

	it.each<[string, SqliteValue, number[]]>([
		["kind", "1", [1, 2, 3]],
		["kind", 1, []],
		["n", 4, [4]],
		["n", "4", [4]],
		["n", null, []],
	])("matches the rows = ? does, converting the value alike: %s, %j", async (column, value, expected) => {
		const db = await items(await openNodeSqliteDatabase(":memory:"));
		const rows = async (equals: string) =>
			(await db.all<{ n: number }>(select(column, equals), value)).map(({ n }) => n);
		expect([await rows(BOUND_EQUALS), await rows("= ?")]).toEqual([expected, expected]);
		await db.close();
	});

	// earendil-works/pi#13369: with SQLite 3.54 a bare `= ?` compiles at every run here.
	it.skipIf(!COUNTS_COMPILES)(
		"is compiled once whatever the value (skipped where node:sqlite has no setAuthorizer)",
		async () => {
			const { db, compiles } = compileCounting();
			await items(db);
			await db.all(select("kind", BOUND_EQUALS), "1");
			const before = compiles();
			for (const kind of ["1", "2", "3"]) await db.all(select("kind", BOUND_EQUALS), kind);
			expect(compiles() - before).toBe(0);
			await db.close();
		},
	);
});
