# Guest manual

There are two ways to arrange a stay. You can find a household that has published its name, or open a private invitation a host has already sent you.

## Ask for a stay

Choose **Continue with Google**. Once signed in, open **Find a household** and enter the household’s public name. Select the right match. You can ask in English or Spanish for something like “Two adults for two weeks in July.” Compare the actual check-in and checkout dates, guest-facing room descriptions and sleeping arrangements. The form also lets you adjust the date window, length of stay and group size.

Choose the exact dates and rooms. Read any overflow arrangement before accepting it. Add arrival notes or special requests and review the complete proposal. When the details are right, choose **Send stay request** or type “Send my request” on the review screen. **Awaiting host confirmation** means the request is on the hosts’ dashboard. The rooms remain available to others until a host confirms.

After you send your first request, **My stay requests** appears. Open it with the same Google account to see the reply, even in a new browser session. You can also ask “Did the hosts confirm?” in the conversation to find your private receipt. You can withdraw while the request is pending. A host approval completes the booking immediately. Your receipt then opens the booked visit and its change, reconfirmation and cancellation controls. If the host declines or the selected rooms change, you can search again.

Once you have signed in, a browser agent that supports WebMCP can help find a published home, check availability and prepare the selection while the page is open. Review the visible details and use the confirmation control to send a request prepared by that agent. To ask from an assistant outside the browser, see the next section.

## Connect an assistant

This feature is not available yet. You may already see **Connected assistants** near the top of the page when signed in, and in the privacy notice, but no assistant can connect until the household's operator enables one. The steps below describe how it works after that. Claude comes first; ChatGPT follows later.

### Connect

1. In Claude, add L’Ayalga as a connector. Claude opens an L’Ayalga page.
2. Choose **Continue with Google** if you are not signed in. Check the account that the page shows. If it is the wrong one, choose **Use another account**.
3. Choose **Continue** only if you just started this connection yourself. If somebody sent you the link, close the page.
4. Read who asks and where the answers go, for example `claude.ai`. Choose **Allow**, or **Do not allow** to refuse. If your browser does not return to Claude, use the **Return to Claude** link.

If you reload the page or change its language after you choose **Allow**, it shows **This request has ended**. The connection request is used up at that point. Go back to Claude and connect again.

A host account cannot connect an assistant. Use a Google account that does not belong to a host.

### What the assistant can see

The assistant can read listed households, available dates, rooms and their terms, and the status of your own requests. It cannot send, change or withdraw a request; you do that on the website. Links in its answers have no language in them, and the website opens in your browser's language.

The answers do not contain your notes, your special requests, your email address or another guest's requests. The sign-in service is different: through it, the assistant's company (Anthropic for Claude) could also read your account's name, email address and picture while the connection exists. Connect only if you accept this.

### Disconnect

Open **Connected assistants** from the page header and choose **Disconnect** next to the assistant. It takes effect at once. Signing out of L’Ayalga does not disconnect an assistant, so disconnect it first if you want it to stop. If the assistant still shows a connection, or cannot connect again on its own, remove L’Ayalga in the assistant and add it again.

## 1. Open your invitation

Your host sends a private invitation link. You can use it without creating an account. Treat it as private: anyone holding a valid link can access that invitation. A new unbooked link normally lasts 30 days. Confirmation and rescheduling extend a valid, unrevoked invitation through checkout plus seven days when needed. Cancellation or withdrawal ends that invitation's access; an extension never revives a revoked or cancelled link.

You can link the invitation to your Google account by signing in with Google from the invitation page. After that, you can sign in with the same Google account from the main sign-in page, and it takes you to your visits. A reminder return link provides a separate, revocable guest session after its capability is validated. These routes all authorize the invitation on the server; knowing a visit identifier is insufficient.

An expired or revoked link cannot be recovered by changing the URL. Contact your host. Signing out clears account and guest-session cookies; it does not erase a private link that someone already holds.

## 2. Search and choose rooms

1. Check the party's adults, children and pets, then choose a stay or a search window.
2. Find options. Only rooms available for the whole stay are offered. Private blocks, closed rooms and rooms occupied by live holds or visits are excluded. A withheld room needs an opening covering the complete stay.
3. Review the recommended room set, sleeping arrangements and capacity. You can change the selected rooms before submitting.
4. If the party fits only with a documented overflow arrangement, explicitly accept that arrangement. A host must then approve it. A party above maximum capacity cannot proceed.

Defaults use the household's date and timezone. Valid future invitation dates are preserved; stale or invalid dates receive a usable future default.

### Remembered preferences

When memory is enabled and usable, a previous ground-floor, upper-floor, separate-bed or double-bed preference can rank otherwise valid room combinations. The explanation identifies matched and unmatched preferences and distinguishes the recommended set from your current choice.

Missing, unavailable, conflicting or unsupported memory produces an explicit fallback. A recommendation never changes your dates, party counts, requests or consent, and never overrides availability or household rules. A ground-floor match is a room attribute, not a promise of step-free access or accessibility. Ask the host about any specific access requirement.

## 3. Information and requests are different

Use **informational notes** for details such as “Thank you for having us.” These are retained with the visit for authorized guests and hosts, but do not themselves ask a host to make a decision. The field accepts up to 1,000 characters.

Use **requests needing a host decision** for something you need the household to approve. This field accepts up to 500 characters. Requests already captured in the invitation remain visible and cannot be silently removed by editing the form. They remain attached when an interrupted booking resumes.

Notes, arrival details and explicit request prose are kept out of the assembled guest-submission model prompt. They remain trusted application data. A free-text change message is different: the agent must read it to interpret the requested change. Avoid unnecessary personal or sensitive information.

## 4. Submit and read the outcome

Submission queues a run and displays its progress. A normal request can place a temporary hold and confirm without a host decision. An explicit request or overflow arrangement pauses for approval before the relevant booking operation. An interrupted request does not necessarily have a hold yet.

- **Confirmed:** the stay and rooms are booked.
- **Waiting for a host:** a decision is needed. Refreshing or opening the same invitation preserves the result.
- **Unavailable or denied:** current capacity, availability or household rules do not allow the request. Review the explanation and change your selection.
- **Expired hold:** those rooms are no longer reserved. Use change controls if they are still offered. Otherwise contact your host for a new invitation, or cancel the old request.
- **Failed run:** follow the displayed recovery guidance. A technical failure is not an approval.

If you lose the connection, leave the form open. Reconnecting does not send anything. Check your invitation or visit in another tab before you try again. Ask your host if the result is unclear. A new search keeps your text but requires another room review. Refreshing or closing a page can erase an unsent draft.

Households can configure their children-family limit and whether parties with pets may overlap. Capacity remains a hard boundary. A host's approval of a special request does not override a rule or an occupancy conflict. Availability and policy are checked again when a booking is written or resumed.

## 5. Change, cancel or withdraw

Use **Request a change** to describe new dates or another change. If your message means you cannot attend, the agent prepares a cancellation review. It cannot cancel merely because you sent that message.

The cancellation control shows the exact current stay and requires your explicit confirmation. An invitation without an active visit offers withdrawal of the request instead. If the stay changes between review and confirmation, you must review the refreshed state; stale details are not accepted.

If the reply is missing on an invitation or reminder page, keep that page open. Reconnect and choose **Check result**. You can check for 15 minutes after cancellation. A broken invitation link alone cannot tell you whether it succeeded. If you closed the page, check **My visits** with your linked account or ask your host.

Confirmed cancellation releases the rooms and retires associated outstanding decisions, runs, reconfirmation jobs and obsolete delivery work. Your invitation then stops granting guest access. Ask your host for a new invitation if your plans change again.

## 6. Reconfirm and choose reminders

Three days before arrival, the coordinator requests reconfirmation. Return to your invitation and choose **Yes, we are coming** or request a change. If no answer is recorded after 24 hours, the household receives a follow-up task. Delivery problems are shown separately from an unanswered request.

Real guests can optionally enable email reminders with explicit consent. Enter an address and open the verification email. Opening its link only displays a review; the verification POST requires a deliberate confirmation. For a matching claimed party, the server can use a verified Google address directly. A typed address is never treated as verified just because it was entered.

If verification loses its reply, choose **Check result** on the same page. This can restore your access for up to 15 minutes after verification while the link and consent remain valid. If you lose that page, check reminder preferences through the original invitation or **My visits**. Ask the host for access if neither is available. Check before requesting another email.

A reminder's return link opens the authorized visit, including reconfirmation, changes and cancellation. Its capability is checked on every request. Changing the address, opting out, cancellation, revocation or expiry can invalidate old links. After an address update from an email session, use the new verification guidance rather than the old session.

Use the preference panel to turn reminders off. Email delivery must be configured by the operator; the interface reports unavailable or failed delivery instead of promising an inbox message. An SES acceptance is not proof of receipt.

## 7. Privacy and help

You see your party's authorized details and guest-facing room labels, not another family's name or a room's private notes. Informational notes are retained under the [data lifecycle](../security/data-lifecycle.md), including terminal-state cleanup. Hosts can inspect and erase their household's stored party memory.

If an invitation is unavailable, a request remains unresolved, or you need an access arrangement, contact your host. The [host manual](host-manual.md) explains their controls.
