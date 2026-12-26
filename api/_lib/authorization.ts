import type {
  AppState,
  AuthorizedSnapshot,
  CapabilitySet,
  FinancialMutation,
  MutationCommand,
  ReconciliationState,
  SessionProfile,
  WorkspaceEnvelopeV3,
} from "../../src/types.js";
import { pushKeys } from "./pushKeys.js";
import { assistKey } from "./gemini.js";
import { HttpError } from "./http.js";

const MEMBER_CAPABILITIES: CapabilitySet = {
  manageInvites: false,
  manageAllGroups: false,
  reconcile: false,
  moderateSocial: false,
};

const OWNER_CAPABILITIES: CapabilitySet = {
  manageInvites: true,
  manageAllGroups: true,
  reconcile: true,
  moderateSocial: true,
};

export function sessionFor(envelope: WorkspaceEnvelopeV3, accountId: string): SessionProfile {
  const link = envelope.accountLinks.find((item) => item.accountId === accountId && item.status === "active");
  if (!link) throw new HttpError(403, "This account does not have access to FairShare.");
  const person = envelope.state.people.find((item) => item.id === link.personId);
  if (!person) throw new HttpError(403, "This account is not linked to a valid person.");
  return {
    accountId,
    personId: person.id,
    role: link.role,
    displayName: person.name,
    capabilities: { ...(link.role === "owner" ? OWNER_CAPABILITIES : MEMBER_CAPABILITIES), ...(assistKey() && { readPictures: true }), ...(pushKeys() && { notify: true }) },
  };
}

export function canAccessExpense(envelope: WorkspaceEnvelopeV3, session: SessionProfile, expenseId: string): boolean {
  const expense = envelope.state.expenses.find((item) => item.id === expenseId);
  if (!expense) return false;
  if (session.role === "owner") return true;
  if (expense.groupId) {
    return envelope.state.groups.some((group) => group.id === expense.groupId && group.memberIds.includes(session.personId));
  }
  return expense.splits.some((split) => split.personId === session.personId);
}

function emptyReconciliation(): ReconciliationState {
  return {
    decisions: {},
    matches: {},
    cashRemaining: "",
    cashTransactions: [],
    secondaryCashTransactions: [],
    cardTransactions: {},
    exportTransactions: {},
  };
}

export function authorizedSnapshot(
  envelope: WorkspaceEnvelopeV3,
  session: SessionProfile,
): AuthorizedSnapshot {
  if (session.role === "owner") {
    return {
      version: 3,
      revision: envelope.revision,
      updatedAt: envelope.updatedAt,
      session,
      state: envelope.state,
    };
  }

  const groupIds = new Set(
    envelope.state.groups
      .filter((group) => group.memberIds.includes(session.personId))
      .map((group) => group.id),
  );
  const personIds = new Set<string>([session.personId]);
  envelope.state.groups.forEach((group) => {
    if (groupIds.has(group.id)) group.memberIds.forEach((personId) => personIds.add(personId));
  });
  envelope.state.expenses.forEach((expense) => {
    if (expense.groupId === null && expense.splits.some((split) => split.personId === session.personId)) {
      expense.splits.forEach((split) => personIds.add(split.personId));
    }
  });
  envelope.state.settlements.forEach((settlement) => {
    if (settlement.groupId === null && (settlement.fromId === session.personId || settlement.toId === session.personId)) {
      personIds.add(settlement.fromId);
      personIds.add(settlement.toId);
    }
  });
  const state: AppState = {
    people: envelope.state.people.filter((person) => personIds.has(person.id)),
    groups: envelope.state.groups.filter((group) => groupIds.has(group.id)),
    expenses: envelope.state.expenses.filter((expense) =>
      expense.groupId ? groupIds.has(expense.groupId) : expense.splits.some((split) => split.personId === session.personId),
    ),
    settlements: envelope.state.settlements.filter((settlement) =>
      settlement.groupId ? groupIds.has(settlement.groupId) : settlement.fromId === session.personId || settlement.toId === session.personId,
    ),
    ...(envelope.state.tripItems && { tripItems: envelope.state.tripItems.filter((item) => groupIds.has(item.groupId)) }),
    reconciliation: emptyReconciliation(),
    dataMigrations: envelope.state.dataMigrations,
    financialActivity: envelope.state.financialActivity?.filter((event) =>
      event.groupId ? groupIds.has(event.groupId) : event.actorPersonId === session.personId,
    ),
  };
  return { version: 3, revision: envelope.revision, updatedAt: envelope.updatedAt, session, state };
}

function financialGroupIdsForMutation(state: AppState, mutation: FinancialMutation): Array<string | null | undefined> {
  switch (mutation.type) {
    case "addExpense":
      return [mutation.expense.groupId];
    case "updateExpense":
    case "updateLinkedExpense":
      return [state.expenses.find((expense) => expense.id === mutation.expense.id)?.groupId, mutation.expense.groupId];
    case "deleteExpense":
    case "pickItems":
    case "attachReceipt":
      return [state.expenses.find((expense) => expense.id === mutation.expenseId)?.groupId];
    case "addSettlement":
      return [mutation.settlement.groupId];
    case "deleteSettlement":
    case "confirmSettlement":
      return [state.settlements.find((settlement) => settlement.id === mutation.settlementId)?.groupId];
    case "addTripItems":
      return mutation.items.map((item) => item.groupId);
    case "updateTripItem":
      return [state.tripItems?.find((item) => item.id === mutation.item.id)?.groupId];
    case "deleteTripItem":
      return [state.tripItems?.find((item) => item.id === mutation.itemId)?.groupId];
    case "setTripMarks":
      return [mutation.groupId];
    default:
      return [];
  }
}

const WHO_MAY: Record<FinancialMutation["type"], "owner" | "member"> = {
  addExpense: "member",
  updateExpense: "member",
  deleteExpense: "member",
  attachReceipt: "member",
  pickItems: "member",
  addSettlement: "member",
  deleteSettlement: "member",
  addTripItems: "member",
  updateTripItem: "member",
  deleteTripItem: "member",
  setTripMarks: "member",
  confirmSettlement: "member",
  setPayPal: "member",
  addPerson: "owner",
  addGroup: "owner",
  updateGroup: "owner",
  deleteGroup: "owner",
  setTripStatus: "owner",
  updateReconciliation: "owner",
  updateLinkedExpense: "owner",
};

export function authorizeMutation(
  envelope: WorkspaceEnvelopeV3,
  session: SessionProfile,
  command: MutationCommand,
): void {
  const mutation = command.mutation;
  // Deny by default: a type that is not listed is refused for everyone.
  const allowed = Object.prototype.hasOwnProperty.call(WHO_MAY, mutation.type) ? WHO_MAY[mutation.type] : undefined;
  if (!allowed) throw new HttpError(403, "This change is not allowed.", "forbidden");
  if (session.role === "owner") {
    const ownerGroupIds = financialGroupIdsForMutation(envelope.state, mutation);
    if (ownerGroupIds.some((groupId) => groupId === undefined)) throw new HttpError(404, "Financial item was not found.", "gone");
    for (const ownerGroupId of new Set(ownerGroupIds.filter((groupId): groupId is string => typeof groupId === "string"))) {
      const group = envelope.state.groups.find((item) => item.id === ownerGroupId);
      if (!group) throw new HttpError(404, "Group was not found.", "gone");
      if (group.status === "closed") throw new HttpError(409, "This group is closed and read-only.", "closed");
    }
    return;
  }
  if (allowed !== "member") throw new HttpError(403, "Only the owner can make this change.", "forbidden");
  const financialGroupIds = financialGroupIdsForMutation(envelope.state, mutation);
  if (financialGroupIds.some((groupId) => groupId === undefined)) throw new HttpError(404, "Financial item was not found.", "gone");
  const stringGroupIds = new Set(financialGroupIds.filter((groupId): groupId is string => typeof groupId === "string"));
  for (const groupId of stringGroupIds) {
    const group = envelope.state.groups.find((item) => item.id === groupId);
    if (!group || !group.memberIds.includes(session.personId)) throw new HttpError(403, "You are not a member of this group.", "forbidden");
    if (group.status === "closed") throw new HttpError(409, "This group is closed and read-only.", "closed");
  }
  if (financialGroupIds.includes(null)) {
    // Outside a group, a member may only involve people they can already see.
    const visible = new Set(authorizedSnapshot(envelope, session).state.people.map((person) => person.id));
    if (mutation.type === "addSettlement") {
      const { fromId, toId } = mutation.settlement;
      if (fromId !== session.personId && toId !== session.personId) throw new HttpError(403, "You cannot change this settlement.", "forbidden");
      if (!visible.has(fromId) || !visible.has(toId)) throw new HttpError(403, "You cannot record a payment with this person.", "forbidden");
    }
    if (mutation.type === "deleteSettlement" || mutation.type === "confirmSettlement") {
      const settlement = envelope.state.settlements.find((item) => item.id === mutation.settlementId);
      if (!settlement || (settlement.fromId !== session.personId && settlement.toId !== session.personId)) {
        throw new HttpError(403, "You cannot change this settlement.", "forbidden");
      }
    }
    const existingExpense = mutation.type === "deleteExpense" || mutation.type === "attachReceipt" || mutation.type === "pickItems"
      ? envelope.state.expenses.find((item) => item.id === mutation.expenseId)
      : mutation.type === "updateExpense"
        ? envelope.state.expenses.find((item) => item.id === mutation.expense.id)
        : undefined;
    const submittedExpense = mutation.type === "addExpense" || mutation.type === "updateExpense" ? mutation.expense : undefined;
    for (const expense of [existingExpense, submittedExpense].filter((item): item is NonNullable<typeof item> => Boolean(item))) {
      // A zero share is not taking part: it would let someone assign debt between other people.
      if (!expense.splits.some((split) => split.personId === session.personId && (split.owes > 0 || split.paid > 0))) throw new HttpError(403, "You cannot change this financial item.", "forbidden");
      if (expense.splits.some((split) => !envelope.state.people.some((person) => person.id === split.personId))) throw new HttpError(400, "Expense participant was not found.", "invalid");
      if (expense.splits.some((split) => !visible.has(split.personId))) throw new HttpError(403, "You cannot add this person to an expense.", "forbidden");
    }
  }
  if (mutation.type === "addExpense" || mutation.type === "updateExpense") {
    const targetGroup = mutation.expense.groupId ? envelope.state.groups.find((group) => group.id === mutation.expense.groupId) : null;
    if (targetGroup && mutation.expense.splits.some((split) => !targetGroup.memberIds.includes(split.personId))) {
      throw new HttpError(400, "Every expense participant must belong to the group.", "invalid");
    }
  }
}
