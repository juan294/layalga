"use client";

import {
  useActionState,
  useEffect,
  useRef,
  useState,
  useTransition,
} from "react";
import { useTranslations } from "next-intl";
import { unstable_rethrow } from "next/navigation";
import {
  ActionRecovery,
  useRecoverableAction,
} from "@/components/recoverable-action";

import {
  MAX_GUEST_NOTES_LENGTH,
  MAX_SPECIAL_REQUEST_LENGTH,
} from "@/agent/task-limits";

import type {
  FindGuestOptionsAction,
  GuestOptionState,
  GuestSearchCriteria,
  GuestSubmitState,
  SubmitGuestVisitAction,
} from "@/core/booking/guest-actions";

import styles from "./guest-ledger.module.css";
import { Field } from "./field";
import { RoomPreferenceExplanation } from "./room-preference-explanation";
import { GuestWebMcpRegistration } from "@/components/webmcp/guest-registration";

const initialOptionState: GuestOptionState = {
  status: "idle",
  options: [],
};
const initialSubmitState: GuestSubmitState = { status: "idle" };
const stayFormatters = new Map<string, Intl.DateTimeFormat>();

interface GuestInviteFormProps {
  token?: string;
  locale: "en" | "es";
  findAction: FindGuestOptionsAction;
  submitAction: SubmitGuestVisitAction;
  defaults: {
    from: string;
    to: string;
    nights: number;
    adults: number;
    children: number;
    pets: number;
    notes: string;
    capturedRequests?: string[];
  };
}

export function GuestInviteForm({
  token,
  locale,
  findAction,
  submitAction,
  defaults,
}: GuestInviteFormProps) {
  const t = useTranslations("Guest");
  const [nativeResult, findFormAction, nativePending] = useActionState(
    findAction,
    initialOptionState,
  );
  const [result, setResult] = useState<GuestOptionState>();
  const [searchPending, startSearch] = useTransition();
  const optionState = result ?? nativeResult;
  const finding = nativePending || searchPending;
  const errorRef = useRef<HTMLParagraphElement>(null);
  const submit = useRecoverableAction(submitAction, initialSubmitState);
  const [criteria, setCriteria] = useState<GuestSearchCriteria>(
    nativeResult.criteria ?? {
      from: defaults.from,
      to: defaults.to,
      nights: defaults.nights,
      adults: defaults.adults,
      children: defaults.children,
      pets: defaults.pets,
    },
  );
  const searchDirty = Boolean(
    optionState.criteria && guestSearchIsStale(optionState.criteria, criteria),
  );
  const optionsVisible =
    optionState.status === "success" && !searchDirty && !finding;
  const optionsHeadingRef = useRef<HTMLHeadingElement>(null);
  const searchFormRef = useRef<HTMLFormElement>(null);
  const optionsWereVisible = useRef(false);
  const changeText =
    (field: "from" | "to") => (event: React.ChangeEvent<HTMLInputElement>) =>
      setCriteria((current) => ({ ...current, [field]: event.target.value }));
  const changeCount =
    (field: "nights" | "adults" | "children" | "pets") =>
    (event: React.ChangeEvent<HTMLInputElement>) =>
      setCriteria((current) => ({
        ...current,
        [field]: Number(event.target.value),
      }));

  useEffect(() => {
    searchFormRef.current?.setAttribute("data-hydrated", "true");
  }, []);

  useEffect(() => {
    if (shouldFocusGuestOptions(optionsWereVisible.current, optionsVisible)) {
      optionsHeadingRef.current?.focus();
    }
    optionsWereVisible.current = optionsVisible;
  }, [optionsVisible]);

  const accessLost =
    optionState.error === "not_found" || submit.state.error === "not_found";
  useEffect(() => {
    if (accessLost || (!finding && optionState.status === "error"))
      errorRef.current?.focus();
  }, [accessLost, finding, optionState]);

  if (accessLost) {
    return (
      <p className={styles.notice} ref={errorRef} tabIndex={-1} role="alert">
        {t("invalidLinkBody")}
      </p>
    );
  }

  return (
    <div className={styles.formStack}>
      {!submit.pending && (
        <GuestWebMcpRegistration
          options={
            optionsVisible ? optionState.options : initialOptionState.options
          }
        />
      )}
      <form
        action={findFormAction}
        aria-busy={finding}
        onSubmit={(event) => {
          event.preventDefault();
          if (finding || submit.pending) return;
          // After a native POST, React stores the old result in hidden action fields.
          const data = new FormData(event.currentTarget);
          for (const key of [...data.keys()]) {
            if (key.startsWith("$ACTION_")) data.delete(key);
          }
          startSearch(async () => {
            try {
              const next = await findAction(initialOptionState, data);
              setResult(
                next.error === "invalid" ? { ...next, criteria } : next,
              );
            } catch (error) {
              unstable_rethrow(error);
              setResult({ status: "error", options: [], error: "unavailable" });
            }
          });
        }}
        className={styles.ruledForm}
        data-hydrated="false"
        data-webmcp-guest-search
        ref={searchFormRef}
      >
        {token ? <input name="token" type="hidden" value={token} /> : null}
        <input name="locale" type="hidden" value={locale} />
        <div className={styles.formHeading}>
          <span className={styles.sequence}>{t("stepDates")}</span>
          <h2>{t("findDatesTitle")}</h2>
        </div>
        <p className={styles.lede}>{t("findDatesLede")}</p>
        <div className={styles.fieldGrid}>
          <Field label={t("windowFrom")} name="from">
            <input
              value={criteria.from}
              readOnly={submit.pending}
              name="from"
              onChange={changeText("from")}
              required
              type="date"
            />
          </Field>
          <Field label={t("windowTo")} name="to">
            <input
              value={criteria.to}
              readOnly={submit.pending}
              name="to"
              onChange={changeText("to")}
              required
              type="date"
            />
          </Field>
          <Field label={t("nights")} name="nights">
            <input
              value={criteria.nights}
              readOnly={submit.pending}
              max={30}
              min={1}
              name="nights"
              onChange={changeCount("nights")}
              required
              type="number"
            />
          </Field>
          <Field label={t("adults")} name="search-adults">
            <input
              min={1}
              name="adults"
              onChange={changeCount("adults")}
              required
              type="number"
              value={criteria.adults}
              readOnly={submit.pending}
            />
          </Field>
          <Field label={t("children")} name="search-children">
            <input
              min={0}
              name="children"
              onChange={changeCount("children")}
              required
              type="number"
              value={criteria.children}
              readOnly={submit.pending}
            />
          </Field>
          <Field label={t("pets")} name="search-pets">
            <input
              min={0}
              name="pets"
              onChange={changeCount("pets")}
              required
              type="number"
              value={criteria.pets}
              readOnly={submit.pending}
            />
          </Field>
        </div>
        <button
          className={styles.primaryButton}
          data-testid="find-options"
          disabled={finding || submit.pending}
          type="submit"
        >
          {finding ? t("findingOptions") : t("findOptions")}
        </button>
        <ActionRecovery target="search" pending={finding} uncertain={false} />
      </form>

      {!finding && !searchDirty && optionState.status === "error" ? (
        <p className={styles.notice} ref={errorRef} tabIndex={-1} role="alert">
          {t(
            optionState.error === "none"
              ? "noOptions"
              : optionState.error === "unavailable"
                ? "optionsUnavailable"
                : "optionsError",
          )}
        </p>
      ) : null}

      {!finding && searchDirty ? (
        <p className={styles.notice} role="status">
          {t("optionsStale")}
        </p>
      ) : null}

      <GuestStayDraft
        defaults={defaults}
        headingRef={optionsHeadingRef}
        locale={locale}
        options={optionState.options}
        search={optionsVisible ? optionState.criteria : undefined}
        submit={submit}
        token={token}
      />
      <ActionRecovery
        target="invitation"
        pending={submit.pending}
        uncertain={submit.uncertain || submit.state.error === "failed"}
      />
    </div>
  );
}

interface GuestStayDraftProps {
  token?: string;
  locale: "en" | "es";
  defaults: GuestInviteFormProps["defaults"];
  options: NonNullable<GuestOptionState["options"]>;
  search?: GuestSearchCriteria;
  submit: ReturnType<typeof useRecoverableAction<GuestSubmitState>>;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
}

// Keep only the text across searches. Each result gets its own room choice and consent.
function GuestStayDraft(props: GuestStayDraftProps) {
  const [draft, setDraft] = useState({
    arrivalTime: "",
    notes: props.defaults.notes,
    requests: "",
  });
  if (!props.search) return null;
  return (
    <GuestRoomReview
      {...props}
      key={guestRoomReviewKey(props.search, props.options)}
      search={props.search}
      draft={draft}
      onEdit={(event) => {
        const { name, value } = event.currentTarget;
        setDraft((current) => ({ ...current, [name]: value }));
      }}
    />
  );
}

interface GuestRoomReviewProps extends GuestStayDraftProps {
  search: GuestSearchCriteria;
  draft: { arrivalTime: string; notes: string; requests: string };
  onEdit: React.ChangeEventHandler<HTMLInputElement | HTMLTextAreaElement>;
}

function GuestRoomReview({
  token,
  locale,
  defaults,
  options,
  search,
  submit,
  draft,
  onEdit,
  headingRef,
}: GuestRoomReviewProps) {
  const t = useTranslations("Guest");
  const firstStay = options[0]?.stay.join("|") ?? "";
  const [selectedStay, setSelectedStay] = useState(firstStay);
  const [selectedByStay, setSelectedByStay] = useState<
    Record<string, string[]>
  >(() =>
    Object.fromEntries(
      options.map((option) => [
        option.stay.join("|"),
        [...option.recommendedRoomIds],
      ]),
    ),
  );
  const selectedOption =
    options.find((option) => option.stay.join("|") === selectedStay) ??
    options[0];
  const selectedIds = selectedByStay[selectedStay] ?? [];
  const selectedRooms =
    selectedOption?.rooms.filter((room) => selectedIds.includes(room.id)) ?? [];
  const partySize = search.adults + search.children;
  const standardCapacity = selectedRooms.reduce(
    (total, room) => total + room.standardCapacity,
    0,
  );
  const maximumCapacity = selectedRooms.reduce(
    (total, room) => total + room.maximumCapacity,
    0,
  );
  const needsOverflow =
    standardCapacity < partySize && maximumCapacity >= partySize;
  const selectionKey = overflowSelectionKey(selectedStay, selectedIds);
  const [consentKey, setConsentKey] = useState<string | null>(null);
  const selectionCanSubmit = guestSelectionCanSubmit(
    selectedIds.length,
    maximumCapacity,
    partySize,
  );

  const toggleRoom = (roomId: string) => {
    setSelectedByStay((current) => {
      const selected = current[selectedStay] ?? [];
      return {
        ...current,
        [selectedStay]: selected.includes(roomId)
          ? selected.filter((id) => id !== roomId)
          : [...selected, roomId],
      };
    });
  };

  return (
    <form
      {...submit.formProps}
      aria-busy={submit.pending}
      className={styles.ruledForm}
      data-webmcp-guest-options
      data-testid="guest-submit-form"
    >
      {token ? <input name="token" type="hidden" value={token} /> : null}
      <input name="locale" type="hidden" value={locale} />
      <input name="stay" type="hidden" value={selectedStay} />
      <input name="adults" type="hidden" value={search.adults} />
      <input name="children" type="hidden" value={search.children} />
      <input name="pets" type="hidden" value={search.pets} />
      <div className={styles.formHeading}>
        <span className={styles.sequence}>{t("stepRooms")}</span>
        <h2 ref={headingRef} tabIndex={-1}>
          {t("chooseRoomsTitle")}
        </h2>
      </div>
      <fieldset className={styles.optionList} disabled={submit.pending}>
        <legend>{t("chooseStay")}</legend>
        {options.map((option) => {
          const value = option.stay.join("|");
          return (
            <label className={styles.option} key={value}>
              <input
                checked={selectedStay === value}
                data-testid="guest-option"
                name="stay-choice"
                onChange={() => setSelectedStay(value)}
                type="radio"
                value={value}
              />
              <span>
                <strong>{formatStay(option.stay, locale)}</strong>
                <small>
                  {t("roomsAvailable", { count: option.rooms.length })}
                  {option.hasOverlap ? ` · ${t("sharedHomeNote")}` : ""}
                </small>
              </span>
            </label>
          );
        })}
      </fieldset>

      {selectedOption?.preferenceExplanation ? (
        <RoomPreferenceExplanation
          explanation={selectedOption.preferenceExplanation}
          selectionChanged={
            selectedIds.length !== selectedOption.recommendedRoomIds.length ||
            selectedIds.some(
              (id) => !selectedOption.recommendedRoomIds.includes(id),
            )
          }
        />
      ) : null}

      {selectedOption ? (
        <fieldset className={styles.roomList} disabled={submit.pending}>
          <legend>{t("chooseExactRooms")}</legend>
          {selectedOption.rooms.map((room) => {
            const recommended = selectedOption.recommendedRoomIds.includes(
              room.id,
            );
            return (
              <label className={styles.roomOption} key={room.id}>
                <input
                  checked={selectedIds.includes(room.id)}
                  data-testid="guest-room-option"
                  name="roomIds"
                  onChange={() => toggleRoom(room.id)}
                  type="checkbox"
                  value={room.id}
                />
                <span>
                  <strong>{room.guestLabel}</strong>
                  <small>
                    {room.floorLabel} · {room.sleepingArrangement}
                  </small>
                  <small>
                    {t("roomCapacity", {
                      standard: room.standardCapacity,
                      maximum: room.maximumCapacity,
                    })}
                    {recommended ? ` · ${t("recommendedRoom")}` : ""}
                  </small>
                  {room.overflowArrangement ? (
                    <small>
                      {t("overflowArrangement", {
                        arrangement: room.overflowArrangement,
                      })}
                    </small>
                  ) : null}
                </span>
              </label>
            );
          })}
        </fieldset>
      ) : null}

      <p className={styles.capacityNote} role="status">
        {t("selectedCapacity", {
          standard: standardCapacity,
          maximum: maximumCapacity,
          guests: partySize,
        })}
      </p>
      {selectedIds.length > 0 && maximumCapacity < partySize ? (
        <p className={styles.notice} role="alert">
          {t("selectedRoomsTooSmall")}
        </p>
      ) : null}
      {needsOverflow ? (
        <label className={styles.consent}>
          <input
            checked={overflowConsentGiven(consentKey, selectionKey)}
            disabled={submit.pending}
            name="overflowConsent"
            onChange={(event) =>
              setConsentKey(event.target.checked ? selectionKey : null)
            }
            required
            type="checkbox"
          />
          <span>{t("overflowConsent")}</span>
        </label>
      ) : null}

      <div className={styles.formHeading}>
        <span className={styles.sequence}>{t("stepDetails")}</span>
        <h2>{t("reviewStayTitle")}</h2>
      </div>
      <div className={styles.fieldGrid}>
        <Field label={t("arrivalTime")} name="arrivalTime">
          <input
            name="arrivalTime"
            type="time"
            value={draft.arrivalTime}
            readOnly={submit.pending}
            onChange={onEdit}
          />
        </Field>
      </div>
      <Field label={t("notes")} name="notes">
        <textarea
          value={draft.notes}
          readOnly={submit.pending}
          onChange={onEdit}
          name="notes"
          rows={3}
          maxLength={MAX_GUEST_NOTES_LENGTH}
          aria-describedby="guest-notes-help"
        />
      </Field>
      <small id="guest-notes-help">{t("notesHelp")}</small>
      {defaults.capturedRequests?.length ? (
        <div>
          <strong>{t("capturedRequests")}</strong>
          <ul>
            {defaults.capturedRequests.map((request, index) => (
              <li key={index}>{request}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <Field label={t("requests")} name="requests">
        <textarea
          name="requests"
          value={draft.requests}
          readOnly={submit.pending}
          onChange={onEdit}
          rows={3}
          maxLength={MAX_SPECIAL_REQUEST_LENGTH}
          aria-describedby="guest-requests-help"
        />
      </Field>
      <small id="guest-requests-help">{t("requestsHelp")}</small>
      {!submit.pending &&
      !submit.uncertain &&
      submit.state.error === "invalid" ? (
        <p className={styles.notice} role="alert">
          {t("submitInvalid")}
        </p>
      ) : null}
      <button
        className={styles.primaryButton}
        data-testid="guest-submit"
        disabled={submit.pending || !selectionCanSubmit}
        type="submit"
      >
        {submit.pending ? t("submitting") : t("submitStay")}
      </button>
    </form>
  );
}

export function guestSearchIsStale(
  searched: GuestSearchCriteria,
  current: GuestSearchCriteria,
): boolean {
  return (
    searched.from !== current.from ||
    searched.to !== current.to ||
    searched.nights !== current.nights ||
    searched.adults !== current.adults ||
    searched.children !== current.children ||
    searched.pets !== current.pets
  );
}

export function guestRoomReviewKey(
  criteria: GuestSearchCriteria,
  options: GuestOptionState["options"],
): string {
  return JSON.stringify([
    criteria,
    options.map((option) => [option.stay, option.recommendedRoomIds]),
  ]);
}

export function overflowSelectionKey(
  stay: string,
  roomIds: readonly string[],
): string {
  return JSON.stringify([stay, [...roomIds].sort()]);
}

export function overflowConsentGiven(
  consentKey: string | null,
  selectionKey: string,
): boolean {
  return consentKey === selectionKey;
}

export function guestSelectionCanSubmit(
  selectedRoomCount: number,
  maximumCapacity: number,
  partySize: number,
): boolean {
  return selectedRoomCount > 0 && maximumCapacity >= partySize;
}

export function shouldFocusGuestOptions(
  wasVisible: boolean,
  isVisible: boolean,
): boolean {
  return !wasVisible && isVisible;
}

function formatStay(stay: readonly [string, string], locale: string): string {
  let format = stayFormatters.get(locale);
  if (!format) {
    format = new Intl.DateTimeFormat(locale, {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    });
    stayFormatters.set(locale, format);
  }
  return `${format.format(new Date(`${stay[0]}T00:00:00Z`))} – ${format.format(
    new Date(`${stay[1]}T00:00:00Z`),
  )}`;
}
