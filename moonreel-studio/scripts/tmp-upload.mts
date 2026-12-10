// Temporary: copies an audio file into MoonReel storage and prints its key (delete after use).
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { saveFile } from "@/lib/storage";
const file = process.argv[2];
const key = `uploads/audio/${randomUUID()}${extname(file).toLowerCase()}`;
await saveFile(key, readFileSync(file));
console.log(key);
process.exit(0);
