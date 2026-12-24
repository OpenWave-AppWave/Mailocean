import { aiDraftAction, previewAction, aiRewriteStepAction, regenerateLineAction, sendTestAction } from "@/app/(app)/campaigns/actions";
import { describeMediaAction } from "@/app/(app)/campaigns/media/actions";
import { importChunkAction, saveContactAction } from "@/app/(app)/contacts/actions";
import { handoverWindowAction } from "@/app/(app)/crm/actions";
import { draftReplyAction, sendReplyAction } from "@/app/(app)/inbox/actions";
import { clearSmtpAction, connectAppAction, disconnectAppAction, saveModelAction, saveSecretAction, saveSmtpAction, sendSmtpTestAction, testConnectionAction } from "@/app/(app)/integrations/actions";
import { checkDomainAction, createMailboxAction, discoverMailboxAction, importMailboxAction, testMailboxAction, updateMailboxAction } from "@/app/(app)/mailboxes/actions";
import { saveReturnsAction, saveSenderAction, testSenderAction } from "@/app/(app)/marketing/actions";
import { addSubscribersAction } from "@/app/(app)/marketing/subscribers/actions";
import { testNewsletterAction } from "@/app/(app)/marketing/newsletters/actions";
import { testTemplateAction, writeCopyAction } from "@/app/(app)/marketing/templates/actions";
import { addApolloAction, addMapsAction, searchApolloAction } from "@/app/(app)/prospects/actions";

/**
 * Server Actions that wait on the network (AI, SMTP/IMAP, DNS, Apollo). The browser calls them through
 * `/api/run/<name>` (`runLong`), because Next.js runs Server Actions one at a time per tab: a 20-second test would
 * hold up every other click. Each still starts with `requireMember()` and validates its input.
 */
export const LONG_ACTIONS = {
  aiDraft: aiDraftAction,
  preview: previewAction,
  aiRewriteStep: aiRewriteStepAction,
  describeMedia: describeMediaAction,
  regenerateLine: regenerateLineAction,
  sendTest: sendTestAction,
  importChunk: importChunkAction,
  saveContact: saveContactAction,
  draftReply: draftReplyAction,
  sendReply: sendReplyAction,
  saveModel: saveModelAction,
  saveSecret: saveSecretAction,
  clearSmtp: clearSmtpAction,
  saveSmtp: saveSmtpAction,
  sendSmtpTest: sendSmtpTestAction,
  checkDomain: checkDomainAction,
  createMailbox: createMailboxAction,
  discoverMailbox: discoverMailboxAction,
  importMailbox: importMailboxAction,
  testMailbox: testMailboxAction,
  updateMailbox: updateMailboxAction,
  saveSender: saveSenderAction,
  saveReturns: saveReturnsAction,
  testSender: testSenderAction,
  testTemplate: testTemplateAction,
  testNewsletter: testNewsletterAction,
  writeCopy: writeCopyAction,
  addSubscribers: addSubscribersAction,
  searchApollo: searchApolloAction,
  addApollo: addApolloAction,
  addMaps: addMapsAction,
  handoverWindow: handoverWindowAction,
  connectApp: connectAppAction,
  testConnection: testConnectionAction,
  disconnectApp: disconnectAppAction,
};
export type LongActions = typeof LONG_ACTIONS;
