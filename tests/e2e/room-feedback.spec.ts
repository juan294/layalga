import { expect, type Locator, type Page } from "@playwright/test";

import { FakeClock } from "../../src/core/clock";
import { createTemporaryHold } from "../../src/core/booking/holds";
import { fixtureStay } from "../../src/test-support/fixture-household";
import { test } from "./helpers/household";
import { checkHostRecovery } from "./helpers/host-recovery";

test.setTimeout(60_000);

async function submit(page: Page, form: Locator) {
  const response = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === new URL(page.url()).pathname,
  );
  await form.getByRole("button", { name: /.+/ }).click();
  expect((await response).status()).toBeLessThan(400);
}

test("room validation preserves the host's details and permits correction", async ({
  page,
  context,
  household,
}) => {
  const [from, to] = fixtureStay(new Date(), 0, 2);
  await household.signIn(context);
  await page.goto("/en/rooms");
  const form = page.locator("form[data-webmcp-host-block]");
  await form.locator('[name="from"]').fill(to);
  await form.locator('[name="to"]').fill(from);
  await form.locator('[name="roomIds"]').first().check();
  await form.locator('[name="publicLabel"]').fill("Family weekend");
  await submit(page, form);
  await expect(form.getByRole("alert")).toContainText("Check the dates");
  await expect(form.locator('[name="from"]')).toHaveValue(to);
  await expect(form.locator('[name="publicLabel"]')).toHaveValue(
    "Family weekend",
  );
  await expect(form.locator('[name="roomIds"]').first()).toBeChecked();

  await form.locator('[name="from"]').fill(from);
  await form.locator('[name="to"]').fill(to);
  await submit(page, form);
  await expect(form.getByRole("status")).toHaveText("Saved.");
  await expect(form.getByRole("alert")).toHaveCount(0);
  const [row] = await household.db<{ count: number }[]>`
    select count(*)::integer as count from public.private_room_blocks
    where home_id = ${household.homeId} and public_label = 'Family weekend'
  `;
  expect(row?.count).toBe(1);
});

test("room conflicts have Spanish feedback and pending forms prevent repeated submission", async ({
  page,
  context,
  household,
}) => {
  const [from, to] = fixtureStay(new Date(), 0, 2);
  const hold = await createTemporaryHold(
    household.db,
    new FakeClock(new Date()),
    {
      invitationId: household.parties[0]!.invitationId,
      stay: [from, to],
      adults: 2,
      roomIds: [household.roomIds[0]!],
    },
  );
  await household.signIn(context);
  await page.goto("/es/rooms");
  const form = page.locator("form[data-webmcp-host-block]");
  await form
    .locator(`[name="roomIds"][value="${household.roomIds[0]}"]`)
    .check();
  await form.locator('[name="publicLabel"]').fill("Fin de semana familiar");
  await form.locator('[name="from"]').fill(from);
  await form.locator('[name="to"]').fill(to);
  await form.locator('[name="privateNote"]').fill("Revisar el cierre");

  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let received!: () => void;
  const started = new Promise<void>((resolve) => {
    received = resolve;
  });
  await page.route("**/es/rooms", async (route) => {
    if (route.request().method() === "POST") {
      received();
      await gate;
    }
    await route.continue();
  });
  try {
    await form.getByRole("button").click();
    await started;
    await expect(form.getByRole("button")).toBeDisabled();
    await expect(form.getByRole("status")).toHaveText("Guardando…");
  } finally {
    release();
  }
  await expect(form.getByRole("alert")).toContainText("entra en conflicto");
  await expect(form.locator('[name="privateNote"]')).toHaveValue(
    "Revisar el cierre",
  );
  await expect(form.getByRole("button")).toBeEnabled();
  const [visit] = await household.db<{ status: string }[]>`
    select status from public.visits where id = ${hold.visitId}
  `;
  expect(visit?.status).toBe("hold");
});

const month = `${new Date().getUTCFullYear() + 1}-02`;
const from = `${month}-03`;
const to = `${month}-07`;

for (const action of ["block", "open", "close"] as const) {
  test(`checks the submitted month after a lost ${action} and removal reply`, async ({
    page,
    context,
    household,
  }) => {
    const { db, homeId, roomIds } = household;
    const block = action === "block";
    const note = `Family use: ${action}`;
    const room = roomIds[action === "open" ? 2 : 0]!;
    await household.signIn(context);
    await page.goto("/en/rooms");
    const form = page.locator(
      block ? "form[data-webmcp-host-block]" : "form[data-webmcp-room-control]",
    );
    if (block) {
      await form.locator(`[name=roomIds][value="${room}"]`).check();
      await form.locator("[name=publicLabel]").fill("Family use");
    } else {
      await form.locator("[name=roomId]").selectOption(room);
      await form.locator("[name=action]").selectOption(action);
    }
    await form.locator("[name=from]").fill(from);
    await form.locator("[name=to]").fill(to);
    await form.locator("[name=privateNote]").fill(note);

    async function stored(active: boolean) {
      const rows = block
        ? await db`select private_note from public.private_room_blocks
          where home_id = ${homeId} and status = 'active'`
        : await db`select private_note from public.room_availability_overrides
          where home_id = ${homeId} and action = ${action} and room_id = ${room}`;
      expect(rows).toEqual(active ? [{ private_note: note }] : []);
    }
    async function fresh(view: Page, active: boolean) {
      await expect(view.getByTestId("room-ledger")).toBeVisible();
      await expect(view.getByText(note, { exact: true })).toHaveCount(
        active ? 1 : 0,
      );
    }
    await checkHostRecovery(page, form, {
      month,
      stored,
      fresh,
      async draft() {
        await expect(form.locator("[name=from]")).toHaveValue(from);
        await expect(form.locator("[name=to]")).toHaveValue(to);
        await expect(form.locator("[name=privateNote]")).toHaveValue(note);
        if (block) {
          await expect(form.locator("[name=publicLabel]")).toHaveValue(
            "Family use",
          );
          await expect(
            form.locator(`[name=roomIds][value="${room}"]`),
          ).toBeChecked();
        } else {
          await expect(form.locator("[name=roomId]")).toHaveValue(room);
          await expect(form.locator("[name=action]")).toHaveValue(action);
        }
      },
    });

    await page.goto(`/en/rooms?month=${month}`);
    const undo = page.locator("li").filter({ hasText: note }).locator("form");
    await checkHostRecovery(page, undo, {
      month,
      stored: (removed) => stored(!removed),
      fresh: (view, removed) => fresh(view, !removed),
    });
  });
}

for (const create of [true, false]) {
  test(`checks a room inventory ${create ? "addition" : "edit"} without replay`, async ({
    page,
    context,
    household,
  }) => {
    const { db, homeId } = household;
    await household.signIn(context);
    await page.goto("/en/rooms");
    const details = page
      .locator("details")
      .filter({
        has: page.getByText(create ? "Add a room" : "Guest Room", {
          exact: true,
        }),
      });
    await details.locator("summary").click();
    const form = details.locator("form");
    if (create) {
      await form.locator("[name=name]").fill("Library");
      await form.locator("[name=floorLabel]").fill("Top floor");
      await form.locator("[name=sleepingArrangement]").fill("Two singles");
    }
    await form.locator("[name=guestLabel]").fill("Reading room");
    await form.locator("[name=privateNotes]").fill("Spare blankets");
    await checkHostRecovery(page, form, {
      async draft() {
        await expect(form.locator("[name=guestLabel]")).toHaveValue(
          "Reading room",
        );
        await expect(form.locator("[name=privateNotes]")).toHaveValue(
          "Spare blankets",
        );
      },
      async stored(saved) {
        const rows = await db`select private_notes from public.rooms
          where home_id = ${homeId} and guest_label = 'Reading room'`;
        expect(rows).toEqual(
          saved ? [{ private_notes: "Spare blankets" }] : [],
        );
      },
      async fresh(view, saved) {
        const ledger = view.getByTestId("room-ledger");
        await expect(ledger.locator("[data-door-state]")).toHaveCount(
          create && saved ? 4 : 3,
        );
        await expect(
          ledger.locator("summary").filter({ hasText: "Reading room" }),
        ).toHaveCount(saved ? 1 : 0);
      },
    });
  });
}

for (const apply of [true, false]) {
  test(`checks a lost proposal redirect and its ${apply ? "application" : "dismissal"}`, async ({
    page,
    context,
    household,
  }) => {
    const { db, homeId } = household;
    await household.signIn(context);
    await page.goto("/en/rooms");
    const form = page.locator("form[data-agent-room-request]");
    const request = `Block Guest Room for family use from ${from} to ${to}.`;
    await form.locator("[name=rawMessage]").fill(request);
    const proposals = () =>
      db`select status from public.room_action_proposals where home_id = ${homeId}`;
    await checkHostRecovery(page, form, {
      redirect: true,
      draft: () =>
        expect(form.locator("[name=rawMessage]")).toHaveValue(request),
      async stored(saved) {
        const runs =
          await db`select request_attempt_count from public.runs where home_id = ${homeId} and task='host_room_request'`;
        expect(runs).toEqual(saved ? [{ request_attempt_count: 1 }] : []);
        if (saved)
          await expect
            .poll(proposals, { timeout: 30_000 })
            .toEqual([{ status: "pending" }]);
      },
      async fresh(view, saved) {
        await expect(view.getByTestId("room-ledger")).toBeVisible();
        await expect(
          view.getByRole("button", { name: "Apply", exact: true }),
        ).toHaveCount(saved ? 1 : 0);
      },
    });
    await page.goto("/en/rooms");
    const decision = page
      .locator("form")
      .filter({
        has: page.getByRole("button", {
          name: apply ? "Apply" : "Dismiss",
          exact: true,
        }),
      });
    await checkHostRecovery(page, decision, {
      month,
      async stored(saved) {
        expect(await proposals()).toEqual([
          { status: saved ? (apply ? "applied" : "dismissed") : "pending" },
        ]);
        const rows =
          await db`select status from public.private_room_blocks where home_id = ${homeId}`;
        expect(rows).toEqual(saved && apply ? [{ status: "active" }] : []);
      },
      async fresh(view, saved) {
        await expect(view.getByTestId("room-ledger")).toBeVisible();
        await expect(
          view.getByRole("button", { name: "Apply", exact: true }),
        ).toHaveCount(saved ? 0 : 1);
        await expect(view.locator("input[name=blockId]")).toHaveCount(
          saved && apply ? 1 : 0,
        );
      },
    });
  });
}
