import { unzipSync } from "fflate";
import {
  EXPENSE_ORIGINAL_MAX_BYTES,
  originalExtension,
  originalSignatureMatches,
} from "./expense-originals/types";

/** Check the container before accepting an email attachment or copying it.
 * Never extract ZIP entries, interpret Office contents or execute documents. */
export function validInboxDocument(bytes: Buffer, mime: string): boolean {
  if (!bytes.length || bytes.length > EXPENSE_ORIGINAL_MAX_BYTES ||
    !originalSignatureMatches(bytes, mime)) return false;
  const extension = originalExtension(mime);
  if (extension === "xml") return true;
  if (extension === "doc" || extension === "xls") {
    // OLE directory stream names are stored as null-terminated UTF-16LE.
    const stream = (name: string) => bytes.includes(Buffer.from(name + "\0", "utf16le"));
    if (stream("VBA") || stream("_VBA_PROJECT_CUR")) return false;
    return extension === "doc" ? stream("WordDocument") : stream("Workbook") || stream("Book");
  }
  const names = new Set<string>();
  let count = 0;
  try {
    unzipSync(bytes, {
      filter: ({ name }) => {
        if (++count > 4096 || name.length > 1024 ||
          /(?:^|\/)(?:vbaProject\.bin$|Basic\/|Scripts\/)/iu.test(name)) {
          throw new Error("Unsupported archive entry");
        }
        names.add(name);
        return false;
      },
    });
  } catch {
    return false;
  }
  if (extension === "odt" || extension === "ods")
    return names.has("mimetype") && names.has("content.xml");
  return names.has("[Content_Types].xml") &&
    names.has(extension === "docx" ? "word/document.xml" : "xl/workbook.xml");
}
