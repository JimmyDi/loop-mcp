import { createCalendarClient } from "./calendar.ts";
import { createContactsClient } from "./contacts.ts";
import { createExcelClient } from "./excel.ts";
import { createMailClient } from "./mail.ts";
import { createMailAttachmentsClient } from "./mail-attachments.ts";
import { createMailboxClient } from "./mailbox.ts";
import { createOneDriveClient } from "./onedrive.ts";
import { createOneDriveManagementClient } from "./onedrive-management.ts";
import { createOneDriveTransferClient } from "./onedrive-transfer.ts";
import { createOneNoteClient } from "./onenote.ts";
import type { AuthorizeGraph } from "./request.ts";
import { createGraphRequest } from "./request.ts";
import { createTodoClient } from "./todo.ts";

export const createGraphClient = (authorize: AuthorizeGraph, request: typeof fetch = fetch) => {
  const send = createGraphRequest(authorize, request);
  return {
    ...createMailClient(send),
    ...createCalendarClient(send),
    ...createOneDriveClient(send),
    ...createContactsClient(send),
    ...createExcelClient(send),
    ...createOneNoteClient(send),
    ...createTodoClient(send),
    ...createMailAttachmentsClient(send),
    ...createMailboxClient(send),
    ...createOneDriveManagementClient(send),
    ...createOneDriveTransferClient(send, request),
  };
};

export type GraphClient = ReturnType<typeof createGraphClient>;
