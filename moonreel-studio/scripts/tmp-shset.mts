// Temporary: updates a Short's hook/title/description (delete after use).
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { shorts } from "@/db/schema";
const [id, json] = process.argv.slice(2);
await db.update(shorts).set(JSON.parse(json)).where(eq(shorts.id, id));
console.log("ok");
process.exit(0);
