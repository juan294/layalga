import {
  customType,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  uuid,
  boolean,
  integer,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export type Locale = "en" | "es";
export type InvitationStatus = "tentative" | "sent" | "converted" | "cancelled";
export type VisitStatus =
  | "hold"
  | "confirmed"
  | "reconfirm_pending"
  | "reconfirmed"
  | "escalated"
  | "cancelled";
export type DecisionStatus = "pending" | "approved" | "declined" | "cancelled";
export type RunStatus =
  "queued" | "running" | "completed" | "interrupted" | "failed";
export type ScheduledJobKind = "reconfirm_chase" | "reconfirm_escalate";
export type ScheduledJobStatus =
  "scheduled" | "running" | "done" | "cancelled" | "quarantined";
export type RecipientKind = "host" | "party";
export type RoomInventoryState =
  "draft" | "available" | "withheld" | "inactive";
export type RoomOverflowPolicy = "none" | "host_approval";
export type RoomAvailabilityAction = "open" | "close";
export type PrivateRoomBlockStatus = "active" | "cancelled";
export type RoomActionProposalKind = "private_block" | "open" | "close";
export type RoomActionProposalStatus = "pending" | "applied" | "dismissed";
export type StayRange = readonly [start: string, end: string];

function parseDateRange(value: string): StayRange {
  const match = /^\[([^,]+),([^\)]+)\)$/.exec(value);

  if (!match) {
    throw new Error(`Unsupported daterange value: ${value}`);
  }

  return [match[1], match[2]];
}

export const dateRange = customType<{
  data: StayRange;
  driverData: string;
}>({
  dataType() {
    return "daterange";
  },
  fromDriver(value) {
    return parseDateRange(value);
  },
  toDriver(value) {
    return `[${value[0]},${value[1]})`;
  },
});

const bytea = customType<{
  data: Uint8Array;
  driverData: Uint8Array;
}>({
  dataType() {
    return "bytea";
  },
});

const createdAt = () =>
  timestamp("created_at", { withTimezone: true, mode: "date" })
    .notNull()
    .defaultNow();

export const homes = pgTable("homes", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().unique(),
  timezone: text("timezone").notNull(),
  policyVersion: integer("policy_version").notNull().default(1),
  petsTogetherAllowed: boolean("pets_together_allowed")
    .notNull()
    .default(false),
  maxFamiliesWithChildren: integer("max_families_with_children")
    .notNull()
    .default(1),
  createdAt: createdAt(),
});

export const rooms = pgTable("rooms", {
  id: uuid("id").primaryKey().defaultRandom(),
  homeId: uuid("home_id")
    .notNull()
    .references(() => homes.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  standardCapacity: integer("beds"),
  guestLabel: text("guest_label"),
  floorLabel: text("floor_label"),
  sleepingArrangement: text("sleeping_arrangement"),
  overflowArrangement: text("overflow_arrangement"),
  maximumCapacity: integer("maximum_capacity"),
  inventoryState: text("inventory_state")
    .$type<RoomInventoryState>()
    .notNull()
    .default("draft"),
  overflowPolicy: text("overflow_policy")
    .$type<RoomOverflowPolicy>()
    .notNull()
    .default("none"),
  displayOrder: integer("display_order").notNull().default(0),
  privateNotes: text("private_notes"),
  createdAt: createdAt(),
});

export const householdPublicListings = pgTable("household_public_listings", {
  homeId: uuid("home_id")
    .primaryKey()
    .references(() => homes.id, { onDelete: "cascade" }),
  handle: uuid("handle").notNull().unique().defaultRandom(),
  displayName: text("display_name").notNull(),
  searchName: text("search_name").notNull(),
  published: boolean("published").notNull().default(false),
});

export const hosts = pgTable("hosts", {
  id: uuid("id").primaryKey().defaultRandom(),
  homeId: uuid("home_id")
    .notNull()
    .references(() => homes.id, { onDelete: "cascade" }),
  displayName: text("display_name").notNull(),
  locale: text("locale").$type<Locale>().notNull(),
  authUserId: uuid("auth_user_id"),
  createdAt: createdAt(),
});

export const parties = pgTable("parties", {
  id: uuid("id").primaryKey().defaultRandom(),
  homeId: uuid("home_id")
    .notNull()
    .references(() => homes.id, { onDelete: "cascade" }),
  familyName: text("family_name").notNull(),
  locale: text("locale").$type<Locale>().notNull(),
  linkToken: text("link_token").unique(),
  linkTokenExpiresAt: timestamp("link_token_expires_at", {
    withTimezone: true,
    mode: "date",
  }),
  authUserId: uuid("auth_user_id"),
  createdAt: createdAt(),
});

export const invitations = pgTable("invitations", {
  id: uuid("id").primaryKey().defaultRandom(),
  homeId: uuid("home_id")
    .notNull()
    .references(() => homes.id, { onDelete: "cascade" }),
  hostId: uuid("host_id")
    .notNull()
    .references(() => hosts.id, { onDelete: "cascade" }),
  partyId: uuid("party_id")
    .notNull()
    .references(() => parties.id, { onDelete: "cascade" }),
  rawMessage: text("raw_message").notNull(),
  structured: jsonb("structured")
    .$type<Record<string, unknown>>()
    .notNull()
    .default({}),
  status: text("status")
    .$type<InvitationStatus>()
    .notNull()
    .default("tentative"),
  captureRunId: uuid("capture_run_id")
    .unique()
    .references(() => runs.id, { onDelete: "set null" }),
  linkScheme: smallint("link_scheme"),
  linkGeneration: uuid("link_generation"),
  linkLocale: text("link_locale").$type<Locale>(),
  linkToken: text("link_token").unique(),
  linkTokenExpiresAt: timestamp("link_token_expires_at", {
    withTimezone: true,
    mode: "date",
  }).default(sql`now() + interval '30 days'`),
  linkTokenRevokedAt: timestamp("link_token_revoked_at", {
    withTimezone: true,
    mode: "date",
  }),
  createdAt: createdAt(),
});

export const hostIdentityClaims = pgTable("host_identity_claims", {
  normalizedEmail: text("normalized_email").primaryKey(),
  hostId: uuid("host_id")
    .notNull()
    .references(() => hosts.id, { onDelete: "cascade" }),
  homeId: uuid("home_id")
    .notNull()
    .references(() => homes.id, { onDelete: "cascade" }),
  authUserId: uuid("auth_user_id").unique(),
  createdAt: createdAt(),
  claimedAt: timestamp("claimed_at", { withTimezone: true, mode: "date" }),
});

export const visits = pgTable("visits", {
  id: uuid("id").primaryKey().defaultRandom(),
  homeId: uuid("home_id")
    .notNull()
    .references(() => homes.id, { onDelete: "cascade" }),
  partyId: uuid("party_id")
    .notNull()
    .references(() => parties.id, { onDelete: "cascade" }),
  invitationId: uuid("invitation_id")
    .notNull()
    .references(() => invitations.id, { onDelete: "cascade" }),
  stay: dateRange("stay").notNull(),
  adults: integer("adults").notNull(),
  children: integer("children").notNull().default(0),
  pets: integer("pets").notNull().default(0),
  specialRequests: text("special_requests").array().notNull().default([]),
  guestNotes: text("guest_notes").notNull().default(""),
  status: text("status").$type<VisitStatus>().notNull().default("hold"),
  holdExpiresAt: timestamp("hold_expires_at", {
    withTimezone: true,
    mode: "date",
  }),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true, mode: "date" }),
  reconfirmRequestedAt: timestamp("reconfirm_requested_at", {
    withTimezone: true,
    mode: "date",
  }),
  reconfirmedAt: timestamp("reconfirmed_at", {
    withTimezone: true,
    mode: "date",
  }),
  escalatedAt: timestamp("escalated_at", { withTimezone: true, mode: "date" }),
  approvalStayHash: text("approval_stay_hash"),
  calendarEligibleAt: timestamp("calendar_eligible_at", {
    withTimezone: true,
    mode: "date",
  }),
  calendarUpdatedAt: timestamp("calendar_updated_at", {
    withTimezone: true,
    mode: "date",
  }),
  calendarSequence: integer("calendar_sequence").notNull().default(0),
  createdAt: createdAt(),
});

export const roomAvailabilityOverrides = pgTable(
  "room_availability_overrides",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    homeId: uuid("home_id")
      .notNull()
      .references(() => homes.id, { onDelete: "cascade" }),
    roomId: uuid("room_id")
      .notNull()
      .references(() => rooms.id, { onDelete: "cascade" }),
    stay: dateRange("stay").notNull(),
    action: text("action").$type<RoomAvailabilityAction>().notNull(),
    createdByHostId: uuid("created_by_host_id")
      .notNull()
      .references(() => hosts.id, { onDelete: "restrict" }),
    idempotencyKey: text("idempotency_key").notNull(),
    requestHash: text("request_hash").notNull(),
    privateNote: text("private_note"),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("room_availability_overrides_home_idempotency_idx").on(
      table.homeId,
      table.idempotencyKey,
    ),
  ],
);

export const privateRoomBlocks = pgTable(
  "private_room_blocks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    homeId: uuid("home_id")
      .notNull()
      .references(() => homes.id, { onDelete: "cascade" }),
    stay: dateRange("stay").notNull(),
    status: text("status")
      .$type<PrivateRoomBlockStatus>()
      .notNull()
      .default("active"),
    publicLabel: text("public_label").notNull(),
    privateNote: text("private_note"),
    createdByHostId: uuid("created_by_host_id")
      .notNull()
      .references(() => hosts.id, { onDelete: "restrict" }),
    idempotencyKey: text("idempotency_key").notNull(),
    requestHash: text("request_hash").notNull(),
    calendarEligibleAt: timestamp("calendar_eligible_at", {
      withTimezone: true,
      mode: "date",
    }),
    calendarUpdatedAt: timestamp("calendar_updated_at", {
      withTimezone: true,
      mode: "date",
    }),
    calendarSequence: integer("calendar_sequence").notNull().default(0),
    cancelledAt: timestamp("cancelled_at", {
      withTimezone: true,
      mode: "date",
    }),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("private_room_blocks_home_idempotency_idx").on(
      table.homeId,
      table.idempotencyKey,
    ),
  ],
);

export const roomOccupancies = pgTable("visit_rooms", {
  id: uuid("id").primaryKey().defaultRandom(),
  visitId: uuid("visit_id").references(() => visits.id, {
    onDelete: "cascade",
  }),
  privateBlockId: uuid("private_block_id").references(
    () => privateRoomBlocks.id,
    { onDelete: "cascade" },
  ),
  roomId: uuid("room_id")
    .notNull()
    .references(() => rooms.id, { onDelete: "cascade" }),
  homeId: uuid("home_id")
    .notNull()
    .references(() => homes.id, { onDelete: "cascade" }),
  stay: dateRange("stay").notNull(),
  createdAt: createdAt(),
});

export const calendarFeeds = pgTable("calendar_feeds", {
  id: uuid("id").primaryKey().defaultRandom(),
  homeId: uuid("home_id")
    .notNull()
    .references(() => homes.id, { onDelete: "cascade" }),
  createdByHostId: uuid("created_by_host_id")
    .notNull()
    .references(() => hosts.id, { onDelete: "restrict" }),
  label: text("label").notNull(),
  locale: text("locale").$type<Locale>().notNull(),
  tokenHash: bytea("token_hash").notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "date" }),
  createdAt: createdAt(),
});

export const agentSessions = pgTable("agent_sessions", {
  key: text("key").primaryKey(),
  sessionId: text("session_id").notNull(),
  data: bytea("data").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
    .notNull()
    .defaultNow(),
});

export const runs = pgTable("runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  homeId: uuid("home_id")
    .notNull()
    .references(() => homes.id, { onDelete: "cascade" }),
  sessionId: text("session_id").notNull(),
  task: text("task").notNull(),
  status: text("status").$type<RunStatus>().notNull().default("running"),
  payload: jsonb("payload")
    .$type<Record<string, unknown>>()
    .notNull()
    .default({}),
  result: jsonb("result").$type<Record<string, unknown>>(),
  startedAt: timestamp("started_at", { withTimezone: true, mode: "date" })
    .notNull()
    .defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true, mode: "date" }),
  heartbeatAt: timestamp("heartbeat_at", { withTimezone: true, mode: "date" }),
  deadlineAt: timestamp("deadline_at", { withTimezone: true, mode: "date" }),
  queueAvailableAt: timestamp("queue_available_at", {
    withTimezone: true,
    mode: "date",
  }),
  lastDispatchedAt: timestamp("last_dispatched_at", {
    withTimezone: true,
    mode: "date",
  }),
  queueClaimedAt: timestamp("queue_claimed_at", {
    withTimezone: true,
    mode: "date",
  }),
  queueClaimToken: uuid("queue_claim_token"),
  executionAttemptCount: integer("execution_attempt_count")
    .notNull()
    .default(0),
  lastError: text("last_error"),
});

export const roomActionProposals = pgTable(
  "room_action_proposals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    homeId: uuid("home_id")
      .notNull()
      .references(() => homes.id, { onDelete: "cascade" }),
    requestedByHostId: uuid("requested_by_host_id")
      .notNull()
      .references(() => hosts.id, { onDelete: "restrict" }),
    runId: uuid("run_id").references(() => runs.id, {
      onDelete: "set null",
    }),
    kind: text("kind").$type<RoomActionProposalKind>().notNull(),
    stay: dateRange("stay").notNull(),
    summary: text("summary").notNull(),
    privateNote: text("private_note"),
    status: text("status")
      .$type<RoomActionProposalStatus>()
      .notNull()
      .default("pending"),
    idempotencyKey: text("idempotency_key").notNull(),
    requestHash: text("request_hash").notNull(),
    appliedAt: timestamp("applied_at", {
      withTimezone: true,
      mode: "date",
    }),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("room_action_proposals_home_idempotency_idx").on(
      table.homeId,
      table.idempotencyKey,
    ),
  ],
);

export const roomActionProposalRooms = pgTable(
  "room_action_proposal_rooms",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    proposalId: uuid("proposal_id")
      .notNull()
      .references(() => roomActionProposals.id, { onDelete: "cascade" }),
    roomId: uuid("room_id")
      .notNull()
      .references(() => rooms.id, { onDelete: "cascade" }),
    homeId: uuid("home_id")
      .notNull()
      .references(() => homes.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("room_action_proposal_rooms_proposal_room_idx").on(
      table.proposalId,
      table.roomId,
    ),
  ],
);

export const pendingDecisions = pgTable("pending_decisions", {
  id: uuid("id").primaryKey().defaultRandom(),
  homeId: uuid("home_id")
    .notNull()
    .references(() => homes.id, { onDelete: "cascade" }),
  visitId: uuid("visit_id").references(() => visits.id, {
    onDelete: "cascade",
  }),
  runId: uuid("run_id")
    .notNull()
    .references(() => runs.id, { onDelete: "cascade" }),
  agentSessionId: text("agent_session_id").notNull(),
  interruptId: text("interrupt_id").notNull(),
  interruptName: text("interrupt_name").notNull(),
  reason: jsonb("reason").$type<Record<string, unknown>>().notNull(),
  status: text("status").$type<DecisionStatus>().notNull().default("pending"),
  decidedByHostId: uuid("decided_by_host_id").references(() => hosts.id, {
    onDelete: "set null",
  }),
  decidedAt: timestamp("decided_at", { withTimezone: true, mode: "date" }),
  note: text("note"),
  applicationError: text("application_error"),
  appliedRunId: uuid("applied_run_id").references(() => runs.id, {
    onDelete: "set null",
  }),
  createdAt: createdAt(),
});

export const auditEvents = pgTable("audit_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  homeId: uuid("home_id")
    .notNull()
    .references(() => homes.id, { onDelete: "cascade" }),
  runId: uuid("run_id").references(() => runs.id, { onDelete: "set null" }),
  actor: text("actor").notNull(),
  kind: text("kind").notNull(),
  payload: jsonb("payload")
    .$type<Record<string, unknown>>()
    .notNull()
    .default({}),
  createdAt: createdAt(),
});

export const scheduledJobs = pgTable(
  "scheduled_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    homeId: uuid("home_id")
      .notNull()
      .references(() => homes.id, { onDelete: "cascade" }),
    visitId: uuid("visit_id")
      .notNull()
      .references(() => visits.id, { onDelete: "cascade" }),
    kind: text("kind").$type<ScheduledJobKind>().notNull(),
    dueAt: timestamp("due_at", { withTimezone: true, mode: "date" }).notNull(),
    status: text("status")
      .$type<ScheduledJobStatus>()
      .notNull()
      .default("scheduled"),
    externalRef: text("external_ref"),
    scheduleClaimedAt: timestamp("schedule_claimed_at", {
      withTimezone: true,
      mode: "date",
    }),
    scheduleClaimToken: uuid("schedule_claim_token"),
    claimedAt: timestamp("claimed_at", { withTimezone: true, mode: "date" }),
    claimToken: uuid("claim_token"),
    attemptCount: integer("attempt_count").notNull().default(0),
    availableAt: timestamp("available_at", {
      withTimezone: true,
      mode: "date",
    })
      .notNull()
      .defaultNow(),
    quarantinedAt: timestamp("quarantined_at", {
      withTimezone: true,
      mode: "date",
    }),
    runId: uuid("run_id").references(() => runs.id, {
      onDelete: "set null",
    }),
    lastError: text("last_error"),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("scheduled_jobs_one_open_kind_per_visit_idx")
      .on(table.visitId, table.kind)
      .where(sql`${table.status} in ('scheduled', 'running')`),
  ],
);

export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    homeId: uuid("home_id")
      .notNull()
      .references(() => homes.id, { onDelete: "cascade" }),
    recipientKind: text("recipient_kind").$type<RecipientKind>().notNull(),
    recipientId: uuid("recipient_id").notNull(),
    visitId: uuid("visit_id").references(() => visits.id, {
      onDelete: "cascade",
    }),
    scheduledJobId: uuid("scheduled_job_id").references(
      () => scheduledJobs.id,
      { onDelete: "set null" },
    ),
    kind: text("kind").notNull(),
    bodyEn: text("body_en").notNull(),
    bodyEs: text("body_es").notNull(),
    readAt: timestamp("read_at", { withTimezone: true, mode: "date" }),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("notifications_reconfirmation_delivery_idx")
      .on(
        table.scheduledJobId,
        table.recipientKind,
        table.recipientId,
        table.kind,
      )
      .where(
        sql`${table.scheduledJobId} is not null and ${table.kind} in ('reconfirm_chase', 'reconfirm_escalation')`,
      ),
  ],
);

export type HostEmailPingKind = "pending_decision" | "reconfirm_escalation" | "pending_stay_request";
export type HostEmailPingStatus =
  | "sending"
  | "failed"
  | "sent"
  | "reserved"
  | "dispatching"
  | "retryable"
  | "unknown"
  | "exhausted";

export const hostEmailPings = pgTable(
  "host_email_pings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    homeId: uuid("home_id")
      .notNull()
      .references(() => homes.id, { onDelete: "cascade" }),
    hostId: uuid("host_id")
      .notNull()
      .references(() => hosts.id, { onDelete: "cascade" }),
    kind: text("kind").$type<HostEmailPingKind>().notNull(),
    sourceId: uuid("source_id").notNull(),
    toAddress: text("to_address").notNull(),
    subject: text("subject").notNull(),
    status: text("status")
      .$type<HostEmailPingStatus>()
      .notNull()
      .default("sending"),
    attempts: integer("attempts").notNull().default(0),
    nextActionAt: timestamp("next_action_at", { withTimezone: true, mode: "date" }),
    messageId: text("message_id"),
    errorName: text("error_name"),
    createdAt: createdAt(),
    sentAt: timestamp("sent_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    uniqueIndex("host_email_pings_kind_source_host_idx").on(
      table.kind,
      table.sourceId,
      table.hostId,
    ),
  ],
);

export const hostNotificationSettings = pgTable("host_notification_settings", {
  hostId: uuid("host_id")
    .primaryKey()
    .references(() => hosts.id, { onDelete: "cascade" }),
  homeId: uuid("home_id")
    .notNull()
    .references(() => homes.id, { onDelete: "cascade" }),
  emailPings: boolean("email_pings").notNull().default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
    .notNull()
    .defaultNow(),
});

/** Private web-runtime contact data; migrations own RLS and composite scope constraints. */
export const guestContacts = pgTable("guest_contacts", {
  id: uuid("id").primaryKey().defaultRandom(),
  invitationId: uuid("invitation_id")
    .notNull()
    .unique()
    .references(() => invitations.id, { onDelete: "cascade" }),
  homeId: uuid("home_id")
    .notNull()
    .references(() => homes.id, { onDelete: "cascade" }),
  partyId: uuid("party_id")
    .notNull()
    .references(() => parties.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  locale: text("locale").$type<Locale>().notNull(),
  generation: integer("generation").notNull().default(1),
  consent: boolean("consent").notNull().default(false),
  verifiedAt: timestamp("verified_at", { withTimezone: true, mode: "date" }),
  verificationAttemptHash: text("verification_attempt_hash"),
  verifiedReturnExpiresAt: timestamp("verified_return_expires_at", {
    withTimezone: true,
    mode: "date",
  }),
  requestedAt: timestamp("requested_at", {
    withTimezone: true,
    mode: "date",
  }).notNull(),
  rateWindowAt: timestamp("rate_window_at", {
    withTimezone: true,
    mode: "date",
  }).notNull(),
  rateCount: integer("rate_count").notNull().default(1),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
    .notNull()
    .defaultNow(),
});

export const guestEmailOutbox = pgTable(
  "guest_email_outbox",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    homeId: uuid("home_id")
      .notNull()
      .references(() => homes.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => guestContacts.id, { onDelete: "cascade" }),
    generation: integer("generation").notNull(),
    kind: text("kind").$type<"verification" | "reconfirm_chase">().notNull(),
    sourceId: uuid("source_id").notNull(),
    status: text("status")
      .$type<"queued" | "sending" | "sent" | "failed" | "cancelled">()
      .notNull()
      .default("queued"),
    attempts: integer("attempts").notNull().default(0),
    availableAt: timestamp("available_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
    claimToken: uuid("claim_token"),
    leaseUntil: timestamp("lease_until", { withTimezone: true, mode: "date" }),
    messageId: text("message_id"),
    errorName: text("error_name"),
    createdAt: timestamp("created_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    uniqueIndex("guest_email_outbox_source_contact_generation_idx").on(
      table.kind,
      table.sourceId,
      table.contactId,
      table.generation,
    ),
  ],
);

export const guestEmailAttempts = pgTable("guest_email_attempts", {
  claimToken: uuid("claim_token").primaryKey(),
  outboxId: uuid("outbox_id")
    .notNull()
    .references(() => guestEmailOutbox.id, { onDelete: "cascade" }),
  homeId: uuid("home_id").notNull(),
  status: text("status")
    .$type<"authorized" | "accepted" | "failed" | "unknown">()
    .notNull(),
  authorizedAt: timestamp("authorized_at", {
    withTimezone: true,
    mode: "date",
  }).notNull(),
  acceptedAt: timestamp("accepted_at", { withTimezone: true, mode: "date" }),
  messageId: text("message_id"),
});

export type StayRequestStatus =
  | "pending"
  | "confirmed"
  | "declined"
  | "withdrawn"
  | "expired"
  | "needs_new_selection";
export const stayRequests = pgTable("stay_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  homeId: uuid("home_id")
    .notNull()
    .references(() => homes.id, { onDelete: "cascade" }),
  listingHandle: uuid("listing_handle").notNull(),
  displayName: text("display_name").notNull(),
  requesterId: uuid("requester_id").notNull(),
  requesterEmail: text("requester_email"),
  idempotencyKey: uuid("idempotency_key").notNull(),
  payloadHash: text("payload_hash").notNull(),
  stay: dateRange("stay"),
  adults: integer("adults"),
  children: integer("children"),
  pets: integer("pets"),
  roomIds: uuid("room_ids").array().notNull(),
  roomTerms: jsonb("room_terms").notNull(),
  overflowConsent: boolean("overflow_consent").notNull(),
  notes: text("notes").notNull(),
  requests: text("requests").notNull(),
  locale: text("locale").$type<Locale>().notNull(),
  status: text("status")
    .$type<StayRequestStatus>()
    .notNull()
    .default("pending"),
  version: integer("version").notNull().default(1),
  decidedByHostId: uuid("decided_by_host_id"),
  visitId: uuid("visit_id"),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
    .notNull()
    .defaultNow(),
  terminalAt: timestamp("terminal_at", { withTimezone: true, mode: "date" }),
});
