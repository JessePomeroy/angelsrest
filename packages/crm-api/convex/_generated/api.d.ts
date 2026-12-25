/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as activityLog from "../activityLog.js";
import type * as adminAuth from "../adminAuth.js";
import type * as auth from "../auth.js";
import type * as authHelpers from "../authHelpers.js";
import type * as blogContent from "../blogContent.js";
import type * as businessRecords from "../businessRecords.js";
import type * as catalogPrivateAssets from "../catalogPrivateAssets.js";
import type * as catalogProductGraphs from "../catalogProductGraphs.js";
import type * as catalogProducts from "../catalogProducts.js";
import type * as clientAdminProvisioning from "../clientAdminProvisioning.js";
import type * as clientWorkspace from "../clientWorkspace.js";
import type * as commerceClosure from "../commerceClosure.js";
import type * as commerceIntakeInbox from "../commerceIntakeInbox.js";
import type * as content from "../content.js";
import type * as contentCleanup from "../contentCleanup.js";
import type * as contentExport from "../contentExport.js";
import type * as contracts from "../contracts.js";
import type * as crm from "../crm.js";
import type * as crons from "../crons.js";
import type * as deliveryUploads from "../deliveryUploads.js";
import type * as documentEmailAttempts from "../documentEmailAttempts.js";
import type * as emailLog from "../emailLog.js";
import type * as emailTemplates from "../emailTemplates.js";
import type * as galleries from "../galleries.js";
import type * as galleryAccess from "../galleryAccess.js";
import type * as galleryPassword from "../galleryPassword.js";
import type * as galleryPasswordStore from "../galleryPasswordStore.js";
import type * as gmailAuthLink from "../gmailAuthLink.js";
import type * as gmailConversations from "../gmailConversations.js";
import type * as gmailNode from "../gmailNode.js";
import type * as gmailState from "../gmailState.js";
import type * as helpers_aboutContactHostContract from "../helpers/aboutContactHostContract.js";
import type * as helpers_aboutPageData from "../helpers/aboutPageData.js";
import type * as helpers_aboutPageValidators from "../helpers/aboutPageValidators.js";
import type * as helpers_applicationFeeVerification from "../helpers/applicationFeeVerification.js";
import type * as helpers_blogContentData from "../helpers/blogContentData.js";
import type * as helpers_blogContentQueries from "../helpers/blogContentQueries.js";
import type * as helpers_blogContentStore from "../helpers/blogContentStore.js";
import type * as helpers_blogContentValidationSupport from "../helpers/blogContentValidationSupport.js";
import type * as helpers_blogContentValidators from "../helpers/blogContentValidators.js";
import type * as helpers_businessSearch from "../helpers/businessSearch.js";
import type * as helpers_catalogCommerce from "../helpers/catalogCommerce.js";
import type * as helpers_catalogDeletion from "../helpers/catalogDeletion.js";
import type * as helpers_catalogEditorTenantOrigins from "../helpers/catalogEditorTenantOrigins.js";
import type * as helpers_catalogPrivateAssetCanarySnapshot from "../helpers/catalogPrivateAssetCanarySnapshot.js";
import type * as helpers_catalogPrivateAssetEditorErrors from "../helpers/catalogPrivateAssetEditorErrors.js";
import type * as helpers_catalogPrivateAssetEditorJournal from "../helpers/catalogPrivateAssetEditorJournal.js";
import type * as helpers_catalogPrivateAssetReceiptContract from "../helpers/catalogPrivateAssetReceiptContract.js";
import type * as helpers_catalogPrivateAssetReceiptValidation from "../helpers/catalogPrivateAssetReceiptValidation.js";
import type * as helpers_catalogPrivateAssetRegistry from "../helpers/catalogPrivateAssetRegistry.js";
import type * as helpers_catalogPrivateAssetRegistryTargets from "../helpers/catalogPrivateAssetRegistryTargets.js";
import type * as helpers_catalogPrivateAssetValidators from "../helpers/catalogPrivateAssetValidators.js";
import type * as helpers_catalogProductData from "../helpers/catalogProductData.js";
import type * as helpers_catalogProductGraphAssets from "../helpers/catalogProductGraphAssets.js";
import type * as helpers_catalogProductGraphChecksum from "../helpers/catalogProductGraphChecksum.js";
import type * as helpers_catalogProductGraphData from "../helpers/catalogProductGraphData.js";
import type * as helpers_catalogProductGraphStore from "../helpers/catalogProductGraphStore.js";
import type * as helpers_catalogProductGraphValidators from "../helpers/catalogProductGraphValidators.js";
import type * as helpers_catalogProductPolicy from "../helpers/catalogProductPolicy.js";
import type * as helpers_catalogProductStore from "../helpers/catalogProductStore.js";
import type * as helpers_catalogProductValidators from "../helpers/catalogProductValidators.js";
import type * as helpers_checkoutAdmission from "../helpers/checkoutAdmission.js";
import type * as helpers_checkoutFinancialSnapshot from "../helpers/checkoutFinancialSnapshot.js";
import type * as helpers_checkoutSnapshot from "../helpers/checkoutSnapshot.js";
import type * as helpers_clientPaymentReadiness from "../helpers/clientPaymentReadiness.js";
import type * as helpers_clientPrintRefunds from "../helpers/clientPrintRefunds.js";
import type * as helpers_clientRefundEvidence from "../helpers/clientRefundEvidence.js";
import type * as helpers_commerceIntakeEnvelope from "../helpers/commerceIntakeEnvelope.js";
import type * as helpers_commerceIntakeJobs from "../helpers/commerceIntakeJobs.js";
import type * as helpers_commercePurposeControl from "../helpers/commercePurposeControl.js";
import type * as helpers_contactPageValidators from "../helpers/contactPageValidators.js";
import type * as helpers_contentLifecycle from "../helpers/contentLifecycle.js";
import type * as helpers_contentRevisionProvenance from "../helpers/contentRevisionProvenance.js";
import type * as helpers_contentSlugHistory from "../helpers/contentSlugHistory.js";
import type * as helpers_contentStore from "../helpers/contentStore.js";
import type * as helpers_contentValidators from "../helpers/contentValidators.js";
import type * as helpers_deleting from "../helpers/deleting.js";
import type * as helpers_documentEmailAttemptValidators from "../helpers/documentEmailAttemptValidators.js";
import type * as helpers_documentNumbering from "../helpers/documentNumbering.js";
import type * as helpers_financialOrderAuthorization from "../helpers/financialOrderAuthorization.js";
import type * as helpers_gmail_connection from "../helpers/gmail/connection.js";
import type * as helpers_gmail_policy from "../helpers/gmail/policy.js";
import type * as helpers_gmail_protocol from "../helpers/gmail/protocol.js";
import type * as helpers_inquiryNotifications from "../helpers/inquiryNotifications.js";
import type * as helpers_invoicePayments from "../helpers/invoicePayments.js";
import type * as helpers_limits from "../helpers/limits.js";
import type * as helpers_lumaprintsConnection from "../helpers/lumaprintsConnection.js";
import type * as helpers_marking from "../helpers/marking.js";
import type * as helpers_mediaValidators from "../helpers/mediaValidators.js";
import type * as helpers_modelingPageData from "../helpers/modelingPageData.js";
import type * as helpers_modelingPageValidators from "../helpers/modelingPageValidators.js";
import type * as helpers_numbering from "../helpers/numbering.js";
import type * as helpers_orderProducerGate from "../helpers/orderProducerGate.js";
import type * as helpers_orderRevenue from "../helpers/orderRevenue.js";
import type * as helpers_orderRouting from "../helpers/orderRouting.js";
import type * as helpers_patching from "../helpers/patching.js";
import type * as helpers_platformClientInput from "../helpers/platformClientInput.js";
import type * as helpers_platformReleaseRecords from "../helpers/platformReleaseRecords.js";
import type * as helpers_portfolioData from "../helpers/portfolioData.js";
import type * as helpers_portfolioValidators from "../helpers/portfolioValidators.js";
import type * as helpers_postContentGraph from "../helpers/postContentGraph.js";
import type * as helpers_postContentIntegrity from "../helpers/postContentIntegrity.js";
import type * as helpers_postContentProjection from "../helpers/postContentProjection.js";
import type * as helpers_postContentQueries from "../helpers/postContentQueries.js";
import type * as helpers_postContentStore from "../helpers/postContentStore.js";
import type * as helpers_postContentValidationSupport from "../helpers/postContentValidationSupport.js";
import type * as helpers_postContentValidators from "../helpers/postContentValidators.js";
import type * as helpers_printFeePolicy from "../helpers/printFeePolicy.js";
import type * as helpers_printFulfillmentJobs from "../helpers/printFulfillmentJobs.js";
import type * as helpers_provisionClientAdmin from "../helpers/provisionClientAdmin.js";
import type * as helpers_publicSiteAvailability from "../helpers/publicSiteAvailability.js";
import type * as helpers_quoteValidity from "../helpers/quoteValidity.js";
import type * as helpers_readApplicationFee from "../helpers/readApplicationFee.js";
import type * as helpers_recurringCalendar from "../helpers/recurringCalendar.js";
import type * as helpers_refundTargetClassifier from "../helpers/refundTargetClassifier.js";
import type * as helpers_richTextContract from "../helpers/richTextContract.js";
import type * as helpers_richTextNodeValidation from "../helpers/richTextNodeValidation.js";
import type * as helpers_richTextValidation from "../helpers/richTextValidation.js";
import type * as helpers_richTextValidationSupport from "../helpers/richTextValidationSupport.js";
import type * as helpers_serverSecrets from "../helpers/serverSecrets.js";
import type * as helpers_siteSettingsData from "../helpers/siteSettingsData.js";
import type * as helpers_stripeAccountOwnership from "../helpers/stripeAccountOwnership.js";
import type * as helpers_stripeConnectStatus from "../helpers/stripeConnectStatus.js";
import type * as helpers_stripeFeeCapture from "../helpers/stripeFeeCapture.js";
import type * as helpers_tenantContext from "../helpers/tenantContext.js";
import type * as helpers_validators from "../helpers/validators.js";
import type * as http from "../http.js";
import type * as inquiries from "../inquiries.js";
import type * as inquiryNotifications from "../inquiryNotifications.js";
import type * as invoices from "../invoices.js";
import type * as kanban from "../kanban.js";
import type * as mediaAssets from "../mediaAssets.js";
import type * as messages from "../messages.js";
import type * as notifications from "../notifications.js";
import type * as orders from "../orders.js";
import type * as platform from "../platform.js";
import type * as platformOffboarding from "../platformOffboarding.js";
import type * as platformReleaseRecords from "../platformReleaseRecords.js";
import type * as platformReleaseRecordsNode from "../platformReleaseRecordsNode.js";
import type * as portal from "../portal.js";
import type * as portfolioGalleries from "../portfolioGalleries.js";
import type * as postContent from "../postContent.js";
import type * as printFulfillmentJobs from "../printFulfillmentJobs.js";
import type * as printImageDiagnostics from "../printImageDiagnostics.js";
import type * as quotes from "../quotes.js";
import type * as recurringInvoices from "../recurringInvoices.js";
import type * as stagingSetup from "../stagingSetup.js";
import type * as stripeFees from "../stripeFees.js";
import type * as stripeFeesStore from "../stripeFeesStore.js";
import type * as tags from "../tags.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  activityLog: typeof activityLog;
  adminAuth: typeof adminAuth;
  auth: typeof auth;
  authHelpers: typeof authHelpers;
  blogContent: typeof blogContent;
  businessRecords: typeof businessRecords;
  catalogPrivateAssets: typeof catalogPrivateAssets;
  catalogProductGraphs: typeof catalogProductGraphs;
  catalogProducts: typeof catalogProducts;
  clientAdminProvisioning: typeof clientAdminProvisioning;
  clientWorkspace: typeof clientWorkspace;
  commerceClosure: typeof commerceClosure;
  commerceIntakeInbox: typeof commerceIntakeInbox;
  content: typeof content;
  contentCleanup: typeof contentCleanup;
  contentExport: typeof contentExport;
  contracts: typeof contracts;
  crm: typeof crm;
  crons: typeof crons;
  deliveryUploads: typeof deliveryUploads;
  documentEmailAttempts: typeof documentEmailAttempts;
  emailLog: typeof emailLog;
  emailTemplates: typeof emailTemplates;
  galleries: typeof galleries;
  galleryAccess: typeof galleryAccess;
  galleryPassword: typeof galleryPassword;
  galleryPasswordStore: typeof galleryPasswordStore;
  gmailAuthLink: typeof gmailAuthLink;
  gmailConversations: typeof gmailConversations;
  gmailNode: typeof gmailNode;
  gmailState: typeof gmailState;
  "helpers/aboutContactHostContract": typeof helpers_aboutContactHostContract;
  "helpers/aboutPageData": typeof helpers_aboutPageData;
  "helpers/aboutPageValidators": typeof helpers_aboutPageValidators;
  "helpers/applicationFeeVerification": typeof helpers_applicationFeeVerification;
  "helpers/blogContentData": typeof helpers_blogContentData;
  "helpers/blogContentQueries": typeof helpers_blogContentQueries;
  "helpers/blogContentStore": typeof helpers_blogContentStore;
  "helpers/blogContentValidationSupport": typeof helpers_blogContentValidationSupport;
  "helpers/blogContentValidators": typeof helpers_blogContentValidators;
  "helpers/businessSearch": typeof helpers_businessSearch;
  "helpers/catalogCommerce": typeof helpers_catalogCommerce;
  "helpers/catalogDeletion": typeof helpers_catalogDeletion;
  "helpers/catalogEditorTenantOrigins": typeof helpers_catalogEditorTenantOrigins;
  "helpers/catalogPrivateAssetCanarySnapshot": typeof helpers_catalogPrivateAssetCanarySnapshot;
  "helpers/catalogPrivateAssetEditorErrors": typeof helpers_catalogPrivateAssetEditorErrors;
  "helpers/catalogPrivateAssetEditorJournal": typeof helpers_catalogPrivateAssetEditorJournal;
  "helpers/catalogPrivateAssetReceiptContract": typeof helpers_catalogPrivateAssetReceiptContract;
  "helpers/catalogPrivateAssetReceiptValidation": typeof helpers_catalogPrivateAssetReceiptValidation;
  "helpers/catalogPrivateAssetRegistry": typeof helpers_catalogPrivateAssetRegistry;
  "helpers/catalogPrivateAssetRegistryTargets": typeof helpers_catalogPrivateAssetRegistryTargets;
  "helpers/catalogPrivateAssetValidators": typeof helpers_catalogPrivateAssetValidators;
  "helpers/catalogProductData": typeof helpers_catalogProductData;
  "helpers/catalogProductGraphAssets": typeof helpers_catalogProductGraphAssets;
  "helpers/catalogProductGraphChecksum": typeof helpers_catalogProductGraphChecksum;
  "helpers/catalogProductGraphData": typeof helpers_catalogProductGraphData;
  "helpers/catalogProductGraphStore": typeof helpers_catalogProductGraphStore;
  "helpers/catalogProductGraphValidators": typeof helpers_catalogProductGraphValidators;
  "helpers/catalogProductPolicy": typeof helpers_catalogProductPolicy;
  "helpers/catalogProductStore": typeof helpers_catalogProductStore;
  "helpers/catalogProductValidators": typeof helpers_catalogProductValidators;
  "helpers/checkoutAdmission": typeof helpers_checkoutAdmission;
  "helpers/checkoutFinancialSnapshot": typeof helpers_checkoutFinancialSnapshot;
  "helpers/checkoutSnapshot": typeof helpers_checkoutSnapshot;
  "helpers/clientPaymentReadiness": typeof helpers_clientPaymentReadiness;
  "helpers/clientPrintRefunds": typeof helpers_clientPrintRefunds;
  "helpers/clientRefundEvidence": typeof helpers_clientRefundEvidence;
  "helpers/commerceIntakeEnvelope": typeof helpers_commerceIntakeEnvelope;
  "helpers/commerceIntakeJobs": typeof helpers_commerceIntakeJobs;
  "helpers/commercePurposeControl": typeof helpers_commercePurposeControl;
  "helpers/contactPageValidators": typeof helpers_contactPageValidators;
  "helpers/contentLifecycle": typeof helpers_contentLifecycle;
  "helpers/contentRevisionProvenance": typeof helpers_contentRevisionProvenance;
  "helpers/contentSlugHistory": typeof helpers_contentSlugHistory;
  "helpers/contentStore": typeof helpers_contentStore;
  "helpers/contentValidators": typeof helpers_contentValidators;
  "helpers/deleting": typeof helpers_deleting;
  "helpers/documentEmailAttemptValidators": typeof helpers_documentEmailAttemptValidators;
  "helpers/documentNumbering": typeof helpers_documentNumbering;
  "helpers/financialOrderAuthorization": typeof helpers_financialOrderAuthorization;
  "helpers/gmail/connection": typeof helpers_gmail_connection;
  "helpers/gmail/policy": typeof helpers_gmail_policy;
  "helpers/gmail/protocol": typeof helpers_gmail_protocol;
  "helpers/inquiryNotifications": typeof helpers_inquiryNotifications;
  "helpers/invoicePayments": typeof helpers_invoicePayments;
  "helpers/limits": typeof helpers_limits;
  "helpers/lumaprintsConnection": typeof helpers_lumaprintsConnection;
  "helpers/marking": typeof helpers_marking;
  "helpers/mediaValidators": typeof helpers_mediaValidators;
  "helpers/modelingPageData": typeof helpers_modelingPageData;
  "helpers/modelingPageValidators": typeof helpers_modelingPageValidators;
  "helpers/numbering": typeof helpers_numbering;
  "helpers/orderProducerGate": typeof helpers_orderProducerGate;
  "helpers/orderRevenue": typeof helpers_orderRevenue;
  "helpers/orderRouting": typeof helpers_orderRouting;
  "helpers/patching": typeof helpers_patching;
  "helpers/platformClientInput": typeof helpers_platformClientInput;
  "helpers/platformReleaseRecords": typeof helpers_platformReleaseRecords;
  "helpers/portfolioData": typeof helpers_portfolioData;
  "helpers/portfolioValidators": typeof helpers_portfolioValidators;
  "helpers/postContentGraph": typeof helpers_postContentGraph;
  "helpers/postContentIntegrity": typeof helpers_postContentIntegrity;
  "helpers/postContentProjection": typeof helpers_postContentProjection;
  "helpers/postContentQueries": typeof helpers_postContentQueries;
  "helpers/postContentStore": typeof helpers_postContentStore;
  "helpers/postContentValidationSupport": typeof helpers_postContentValidationSupport;
  "helpers/postContentValidators": typeof helpers_postContentValidators;
  "helpers/printFeePolicy": typeof helpers_printFeePolicy;
  "helpers/printFulfillmentJobs": typeof helpers_printFulfillmentJobs;
  "helpers/provisionClientAdmin": typeof helpers_provisionClientAdmin;
  "helpers/publicSiteAvailability": typeof helpers_publicSiteAvailability;
  "helpers/quoteValidity": typeof helpers_quoteValidity;
  "helpers/readApplicationFee": typeof helpers_readApplicationFee;
  "helpers/recurringCalendar": typeof helpers_recurringCalendar;
  "helpers/refundTargetClassifier": typeof helpers_refundTargetClassifier;
  "helpers/richTextContract": typeof helpers_richTextContract;
  "helpers/richTextNodeValidation": typeof helpers_richTextNodeValidation;
  "helpers/richTextValidation": typeof helpers_richTextValidation;
  "helpers/richTextValidationSupport": typeof helpers_richTextValidationSupport;
  "helpers/serverSecrets": typeof helpers_serverSecrets;
  "helpers/siteSettingsData": typeof helpers_siteSettingsData;
  "helpers/stripeAccountOwnership": typeof helpers_stripeAccountOwnership;
  "helpers/stripeConnectStatus": typeof helpers_stripeConnectStatus;
  "helpers/stripeFeeCapture": typeof helpers_stripeFeeCapture;
  "helpers/tenantContext": typeof helpers_tenantContext;
  "helpers/validators": typeof helpers_validators;
  http: typeof http;
  inquiries: typeof inquiries;
  inquiryNotifications: typeof inquiryNotifications;
  invoices: typeof invoices;
  kanban: typeof kanban;
  mediaAssets: typeof mediaAssets;
  messages: typeof messages;
  notifications: typeof notifications;
  orders: typeof orders;
  platform: typeof platform;
  platformOffboarding: typeof platformOffboarding;
  platformReleaseRecords: typeof platformReleaseRecords;
  platformReleaseRecordsNode: typeof platformReleaseRecordsNode;
  portal: typeof portal;
  portfolioGalleries: typeof portfolioGalleries;
  postContent: typeof postContent;
  printFulfillmentJobs: typeof printFulfillmentJobs;
  printImageDiagnostics: typeof printImageDiagnostics;
  quotes: typeof quotes;
  recurringInvoices: typeof recurringInvoices;
  stagingSetup: typeof stagingSetup;
  stripeFees: typeof stripeFees;
  stripeFeesStore: typeof stripeFeesStore;
  tags: typeof tags;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  betterAuth: import("@convex-dev/better-auth/_generated/component.js").ComponentApi<"betterAuth">;
};
