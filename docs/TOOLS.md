# Tool reference

Every tool, its parameters, guards and return shape. Settings the tools read are in
[CONFIGURATION.md](CONFIGURATION.md); field-level detail and spec deviations are in [API.md](API.md).

## 📅 Class Management

### `getClasses`
Get all classes with comprehensive filtering options.

**Parameters:**
- `startDate` (optional): Start date in YYYY-MM-DD format
- `endDate` (optional): End date in YYYY-MM-DD format
- `locationIds` (optional): Array of location IDs
- `classDescriptionIds` (optional): Array of class type IDs
- `staffIds` (optional): Array of instructor IDs

Given only one of `startDate` and `endDate`, it covers that one day. With neither, it covers now through 7 days ahead in the site's zone.

**Returns:** List of classes with availability, instructor, location, and booking status

### `getClassDescriptions`
Get all class types offered (Vinyasa, Hatha, Hot Yoga, etc.).

**Returns:** Complete list of class types with descriptions and prerequisites

### `getClassSchedules`
Get recurring class schedules/templates.

**Parameters:**
- `locationIds` (optional): Filter by locations
- `sessionTypeIds` (optional): Filter by session type. There is no class-description filter on this endpoint.
- `staffIds` (optional): Filter by instructors
- `programIds` (optional): Filter by programs

A legacy `classDescriptionIds` argument is ignored: the endpoint has no
class-description filter, so its values were never a valid filter here. Send
`sessionTypeIds` instead.

### `addClientToClass`
Book a client into a class.

**Parameters:**
- `clientId` (required): Client ID
- `classId` (required): Class ID to book
- `requirePayment` (optional): Require payment (default true)
- `waitlist` (optional): Add to waitlist if full
- `test` (optional, default false): Dry run, sent as `Test: true`. Mindbody validates the booking and saves no visit; the result has `dryRun: true` and no `visitId`, and the class cache is not cleared. Observed on `-99` (2026-11-17)

### `removeClientFromClass`
Cancel a client's class booking.

**Parameters:**
- `clientId` (required): Client ID
- `classId` (required): Class ID
- `lateCancel` (optional): Mark as late cancellation. Refused unless a late-cancel window applies (see [Late-cancel windows](CONFIGURATION.md#late-cancel-windows)), and then only for a class starting within that many hours. The class and the client's booked seat are checked first, as for any cancel (see Guards); the seat's pricing option is read for a `serviceId` rule
- `sendEmail` (optional): Email the client about the cancellation (default false), sent as `SendEmail`. Not a dry run: `true` can email a real client. A refused cancel sends nothing, so no email

**Guards** (every cancel, late or normal; all before the POST, each refusing with `success: false` and no write):
- The site timezone resolves.
- The class is found as an upcoming class: `GET /class/classes` by `ClassIds`, from now through two years ahead. Not found, returned twice, or started (site zone) is refused.
- The client holds exactly one visit for that class: `GET /client/clientschedule` for the class's day, waitlist entries included. None (or only another client's) is "not found for this client"; two is refused as ambiguous.
- The visit's seat state (`seatState` in `src/tools/seatState.ts`) is `booked`. A waitlist entry is refused with a pointer to waitlist removal; a signed-in or already late-cancelled visit is refused.

Any failed lookup refuses. So every cancel costs two GETs plus the cached site lookup. A late cancel then applies its late-cancel window (see Configuration). The POST body is unchanged: `ClientId`, `ClassId`, `LateCancel` (true or false), `SendEmail`.

### `getWaitlistEntries`
View waitlist entries for classes. At least one filter is required; with none, the call is refused before any request (the endpoint answers 400 `MissingRequiredFields`, C-10). Entries carry no queue position (C-9).

**Parameters:**
- `classScheduleIds` (optional): Class schedule IDs
- `classIds` (optional): Specific class IDs
- `clientIds` (optional): Filter by clients

### `substituteClassTeacher`
Substitute an instructor for a class.

**Parameters:**
- `classId` (required): Class ID
- `substituteTeacherId` (required): The incoming instructor's staff ID, sent as `StaffId`. The original teacher is implied by the class, so it is not a parameter (C-11). Unverified against the sandbox: the endpoint has no `Test` flag (E-1)

### `getClassVisits`
Get client visits and attendance for one class, including sign-in status and late cancellations. A `Visit` carries no client name, email or phone, so each row returns `clientId` and `clientUniqueId` instead (C-13); `locationName` comes from the cached location catalogue and is `undefined` when it does not hold the id.

**Parameters:**
- `classId` (required): Class ID
- `lastModifiedDate` (optional): Only visits modified after this date (YYYY-MM-DD)

## 👥 Client Management

### `getClients`
Search and retrieve client information.

**Parameters:**
- `searchText` (optional): Search by name/email/phone
- `clientIds` (optional): Specific client IDs, any number. Mindbody refuses more than 20 per request, so the server sends them in batches of 20 (`MAX_CLIENT_IDS_PER_REQUEST`), one after another, and merges the results de-duplicated by ID; `totalClients` is the merged count. If any batch fails, the call fails.
- `lastModifiedDate` (optional): Recently modified clients
- `isProspect` (optional): Filter prospects

**Returns:** `{ clients, totalClients }`. Each client has contact info, emergency contact, liability, status and membership icon, plus `notes`, `yellowAlert`, `redAlert` and `clientRelationships`.

- `notes`, `yellowAlert` and `redAlert` are staff text, absent when Mindbody sends none or only whitespace. Do not show them to clients: the spec says so for `Notes`.
- `clientRelationships` rows are `{ relatedClientId, relatedUniqueId, relationshipName, relationship: { id, relationshipName1, relationshipName2 } }`; any field Mindbody leaves out, including the whole `relationship` object, is absent. In Mindbody's wording, for client Jim related to John, "Jim is a RelationshipName1 of John. John is a RelationshipName2 of Jim."
- Relationships are returned even for a client requested alone; related clients need not be requested together, although the spec says otherwise ([D-17](mindbody-spec-discrepancies.md#d-17-clientrelationships-is-returned-for-a-client-requested-alone)). Whether Mindbody ever leaves one out has not been verified.

### `addClient`
Register a new client.

**Parameters:**
- `firstName` (required): First name
- `lastName` (required): Last name
- `email` (optional): Email address
- `mobilePhone` (optional): Mobile phone
- `birthDate` (optional): Birth date
- Plus address, emergency contact, and preference fields

### `updateClient`
Update existing client information.

**Parameters:**
- `clientId` (required): Client ID
- `updates` (required): Object with fields to update. Omitted fields are left alone; an empty string is sent to Mindbody as given
  - `updates.notes`: The account note, which staff write for staff. It replaces the whole note, so to add to one, read it with `getClients` and send the old and new text together. An empty string clears the note (E-10). A value that is not a string (`null` included) or holds only whitespace is refused before any request
- `replaceExistingNotes` (optional, default false): Lets `updates.notes` replace or clear a note that has text in it

**Notes guard:** with `updates.notes` and without `replaceExistingNotes: true`, the client is read first, inactive clients included. The whole update is refused with no POST when the client has a note with different text, is not found, or cannot be read. A note that holds only whitespace counts as empty, so it is not protected. The refusal never repeats the note. A note that someone else changes between your read and the write is not detected.

**Returns:** `{ success, client, message }`. With `updates.notes`, the client is read again after the POST and the result adds `accepted: true` and `notesOutcome`. `success` is true only for `saved` and `cleared`. For any other outcome Mindbody accepted the request, including any other fields in it, but the note is not confirmed:

| `notesOutcome` | The fresh read shows |
|---|---|
| `saved` | The requested text, ignoring line-ending style and surrounding whitespace |
| `cleared` | No text (empty, `null` or only whitespace), after an empty string was sent |
| `blank` | No text (empty, `null` or only whitespace), after text was sent |
| `different` | Other text |
| `unchecked` | Nothing usable: the read failed, or returned no such client or no usable `Notes` value. Also used, with no read and no `client`, when Mindbody answered for a different client ID |

When a call with `updates.notes` fails, the message gives Mindbody's error code or the HTTP status when there is one, but not its text, which can quote the note. An update that gets a 5xx or no response is never retried, and the message says the outcome is unknown.

Yellow and red alerts cannot be changed.

### `getClientVisits`
Get client's attendance history.

**Parameters:**
- `clientId` (required): Client ID
- `startDate` (optional): Start date
- `endDate` (optional): End date

Given only one of `startDate` and `endDate`, it covers that one day. With neither, it covers the last 30 days through today in the site's zone.

**Returns:** Visit history with attendance stats, no-shows, late cancels. `totalNoShows` counts visits that have started (site-local time) with neither a sign-in nor a late cancel; a visit still to come is listed and counted in `totalVisits`, but is not a no-show. A visit carries ids only (C-15), so `location` and `instructor` come from the cached location and staff catalogues and are `undefined` when the catalogue does not hold the id; `locationId` and `staffId` are always on the row. The `byLocation` and `byInstructor` roll-ups count signed-in visits under the resolved name, else the raw id, and skip a visit with neither.

### `getClientSchedule`
A client's bookings in a window, one flat row per booking, for working out which booking to cancel. Read-only. Reads `GET /client/clientschedule` (every page, `IncludeWaitlistEntries: true`). When some rows have a `ClassId`, it also reads `GET /class/classes` for those classes, to learn their program. It does not decide whether a cancellation would be late: that is the cancel path's job. This tool reports timestamps only.

**Parameters:**
- `clientId` (required): Client ID
- `startDate`, `endDate` (optional): YYYY-MM-DD, sent unchanged. Given only one of `startDate` and `endDate`, it covers that one day. With neither: today through 30 days ahead in the site's zone (`DEFAULT_CLIENT_SCHEDULE_WINDOW_DAYS`)

`productId` (the visit's pricing option) and `sessionTypeId` (from the class) are also returned; late-cancel rules match on them.

**`kind`**, checked in this order:
1. `waitlist`: `WaitlistInfo.WaitlistId` is set. Not a seat; `waitlistEntryId` is the entry
2. `appointment`: `AppointmentId > 0`. Cancel with `cancelAppointments`
3. `enrollment`: the class's program has `ScheduleType: Enrollment`. Cancel with `cancelEnrollmentVisits` (`visitId`)
4. `class`: any other class visit, including a class `/class/classes` did not return. Cancel with `removeClientFromClass` (`classId`)

**Returns:** `{ bookings: [{ kind, visitId, classId, classScheduleId, appointmentId, appointmentStatus, startDateTime, endDateTime, name, staffId, staffName, locationId, locationName, serviceId, serviceName, programId, programName, state, signedIn, lateCancelled, missed, isWaitlisted, waitlistEntryId }], totalBookings }`, sorted by start. `state` is the seat state (`waitlisted`, `late-cancelled`, `signed-in` or `booked`, in that precedence) on class, enrollment and waitlist rows, and `undefined` on appointments, which keep `appointmentStatus`. `classId` is `undefined` on appointments and `appointmentId` on class rows. Staff and location names come from the cached catalogues, and a name is `undefined` when the catalogue does not hold the id. `programId`/`programName`/`classScheduleId` are `undefined` on appointments. The exported function is `getClientScheduleTool(clientId, startDate?, endDate?, client?, cache?)` in `src/tools/clientSchedule.ts`.

### `getClientMemberships`
View client's active memberships.

**Parameters:**
- `clientId` (required): Client ID
- `locationId` (optional): Filter by location

### `addClientArrival`
Check in a client at the studio.

**Parameters:**
- `clientId` (required): Client ID
- `locationId` (required): Location ID

When Mindbody answers without adding an arrival, the result is `success: false`, `arrivalAdded: false` and the message "Mindbody added no arrival. The client was not checked in."

When Mindbody's answer does not say whether the arrival was added, the result is `success: false` with no `arrivalAdded`, and the message says the outcome is unknown. Check in Mindbody whether the client was checked in before retrying.

The result has the same shape when the request may have reached Mindbody but its outcome was lost: a 5xx, a redirect (which is not followed), a timeout, no response at all, or a reply that is cut off or not valid JSON. The message then ends with the error detail. A refusal (a 4xx), or an error before the request is sent, returns `success: false`, `arrivalAdded: false` and the error text: the client was not checked in.

### `getClientAccountBalances`
Get client's account and credit balances.

**Parameters:**
- `clientId` (required): Client ID

**Returns:** `{ accountBalance, creditCard?: { cardType, lastFour } }`. When Mindbody returns no client for the id, the call fails with a client not found error; it never reports that as a zero balance.

### `getClientContracts`
View client's contracts and auto-renewing memberships.

**Parameters:**
- `clientId` (required): Client ID

### `getClientFormulaNotes`
Read a client's formula notes (`GET /client/clientformulanotes`, every page fetched). Read-only: adding and deleting notes are not exposed. There is no site-wide listing; each call is scoped to a client, an appointment, or both.

**Parameters** (at least one is required; with neither, the call is refused before any request):
- `clientId` (optional): Client ID
- `appointmentId` (optional): Only notes tied to this appointment

**Returns:** `{ formulaNotes: [{ id, clientId, appointmentId, entryDate, note, siteId, siteName, staffName }], totalFormulaNotes }`. Notes are cross-regional, so a note's `clientId` is the client's ID at the site the note came from and can differ from the requested one. `staffName` is set only for notes tied to an appointment.

### `getClientContactLogs`
Read a client's contact logs (`GET /client/contactlogs`, every page fetched through `fetchAllPages`, list key `ContactLogs`). Read-only. Adding and deleting are the write tools `addContactLog` and `deleteContactLog`.

The endpoint's own defaults are `StartDate` = the current date and `EndDate` = the start date, so the tool always sends an explicit wide window (`StartDate: 2000-01-01`, `EndDate: 2100-12-31`, exported as `CONTACT_LOG_START_DATE` and `CONTACT_LOG_END_DATE` in `src/tools/clientContactLogs.ts`) to return the client's whole history. `deleteContactLog` looks a log up with the same window.

**Parameters:**
- `clientId` (required): Client ID. An empty or blank id is refused before any request.

**Returns:** `{ contactLogs: [{ id, text, contactMethod, contactName, createdDateTime, followupByDate, createdBy }], totalContactLogs }`. `createdBy` is `{ id, name }` from each log's `CreatedBy`, the staff member who created the log: `id` is the staff ID and `name` is `Name`, else `DisplayName`, else `FirstName LastName`. `createdBy` is `undefined` when the log has no `CreatedBy` (a system-generated log or a dry run's echo). `createdDateTime` and `followupByDate` are the site-local strings Mindbody returns, unchanged. `AssignedTo`, `Comments` and `Types` are not mapped. The endpoint's `staffIds`, `typeIds`, `subtypeIds` and `showSystemGenerated` filters are not exposed.

### `addContactLog`
Add one contact log to one client (`POST /client/addcontactlog`). Write tool: hidden from `tools/list` and refused on `tools/call` in read-only mode, before any request.

**Parameters:**
- `clientId` (required): Client ID
- `contactMethod` (required): How the client wants to be contacted (the spec's required `ContactMethod`)
- `text` (optional): The body of the contact log
- `isComplete` (optional): When true, the contact log is marked complete
- `test` (optional, default false): Dry run, sent as `Test: true`. Mindbody validates the request and saves nothing; the result is `{ success: true, dryRun: true, message }` with no `id`. Mindbody never fills `CreatedBy` on a dry run (observed 2026-12-04), and the message says so. Repeat without `test` to add the log.

**Body:** `ClientId` and `ContactMethod`; `Text` and `IsComplete` only when given; `Test: true` only on a dry run. `AssignedToStaffId`, `FollowupByDate`, `ContactName`, `Comments` and `Types` are not exposed. Missing, blank or wrongly typed arguments are refused before any request.

**Returns:** `{ success: true, id, message }`, where `id` is the new contact log's `Id` from the response. `{ success: false, message }` when Mindbody refuses, when the response carries no positive `Id`, or when the POST fails (Mindbody's error text is in `message`). A failed write is never retried.

### `deleteContactLog`
Delete one contact log by ID for one client (`DELETE /client/deletecontactlog`, query `ClientId` and `ContactLogId`). Write tool: hidden from `tools/list` and refused on `tools/call` in read-only mode, before any request.

**Parameters:**
- `clientId` (required): Client ID
- `contactLogId` (required): The contact log ID, a positive integer

**Guards, before the DELETE:** reads the client's contact logs with the same wide window as `getClientContactLogs`, every page. If the log with that ID is not on that client (including a returned log whose `Client.Id` names another client), or the read fails, the call returns `{ success: false, message }` and sends no DELETE request. Missing, blank or wrongly typed arguments are refused before any request.

**Returns:** `{ success: true, deleted: true, contactLogId, message }`, or `{ success: false, message }` when refused or when the DELETE fails. A failed write is never retried.

### `updateClientService`
Change the active date, the expiration date or both on one pricing option (pack) a client already owns (`POST /client/updateclientservice`). Write tool: hidden from `tools/list` and refused on `tools/call` in read-only mode, before any request.

**Verified on production with a test account (E-8):** `ServiceId` is the purchase's own ID, both dates in one request are honoured, and `Test: true` saves nothing.

**Parameters:**
- `clientId` (required): Client ID
- `serviceId` (required): The client's own purchase, `services[].id` from `getClientCompleteInfo` (pass `startDate: "2000-01-01"` there to include expired purchases). Not `productId`, which is the pricing option every buyer shares
- `activeDate`, `expirationDate` (at least one): YYYY-MM-DD, site-local, sent as `T00:00:00`. A new active date on its own also moves the expiration date by the same number of days; send both to choose both. A new expiration date leaves the active date alone (E-8)
- `test` (optional, default false): Dry run, sent as `Test: true`

**Refused with no POST:** neither date, an invalid date, an expiration date before the active date (the one given, or the one the purchase has when only `expirationDate` is given), a `serviceId` above the request's int32 limit, a purchase not found on that client, or a failed lookup.

**Returns:** `{ success, serviceId, serviceName, before, after, accepted, dryRun, message }`, where `before` and `after` are `{ activeDate, expirationDate }`. The purchase is read again after the POST, and `success` is true only when that read shows the expected dates. With only `activeDate`, `after.expirationDate` is whatever Mindbody then holds. `accepted: true` with `success: false` means Mindbody took the request but the result was not as expected: a date differs, a dry run changed the dates, the read-back failed, or Mindbody answered for a different purchase ID. If Mindbody answers `Action: Failed`, which the spec lists but has not been seen here, `success` is false and `accepted` is absent. If only one of two dates was honoured, the message says to set them in two calls. A 5xx or lost response is never retried and the message says the outcome is unknown.

The session count and the sale date cannot be changed.

### `getClientPurchases`
A client's purchase history with prices (`GET /client/clientpurchases`, every page fetched, list key `Purchases`). Read-only. Use it to value what a client bought, to check for an existing sale before a `checkoutShoppingCart` (a one-day window), or to read a sale back afterwards by `saleId`, including a web-app sale at an overridden price (it reads back as plain `price`/`unitPrice`; there is no override flag).

**Parameters:**
- `clientId` (required): Client ID
- `startDate`, `endDate` (optional): YYYY-MM-DD, site-local, sent as `StartDate` `T00:00:00` and `EndDate` `T23:59:59`. Both are always sent, because the endpoint's own defaults (`now` through end of today) return almost nothing. With neither: 365 days back through today in the site's zone. With only `endDate`: from 365 days before that date, which must be a valid calendar date; the date part of a timestamp is used. With only `startDate`: through today in the site's zone, or through the `startDate`'s own day when that is later; the same calendar-date rule applies. With both: each must be a valid calendar date and the day of `startDate` must not be after the day of `endDate`, or the call is refused before any request. On one day, the times are compared, at the precision given, only when both are offset-free `YYYY-MM-DDTHH:MM:SS` timestamps (fraction optional); any other pair on one day is sent unchanged. Only a date-only value gets the default times: a timestamp with a `T` keeps its own time, so an `endDate` of `2026-10-31T12:00:00` stops at noon. A lone `startDate` timestamp on the last day of its range ends at the following midnight, so the range is never inverted or empty; a `T24` time on that day is refused. A lone date, and the start counted back from a lone `endDate`, must be in the years 1900 to 2100. Only the date part is validated, not the time, and an offset is forwarded but not interpreted. An empty string or a value that is not a string is refused; leave the field out, or pass `null`, for its default.
- `saleId` (optional): Only the record for this sale

**Returns:** `{ purchases: [{ description, price, amountPaid, discount, tax, returned, quantity, accountPayment, sale: { id, saleDateTime, locationId, purchasedItems: [{ id, isService, description, unitPrice, quantity, totalAmount, returned, contractId, expDate, activeDate }], payments: [{ id, amount, method, type, transactionId }] } }], totalPurchases }`. An `AccountPayment: true` record (a payment onto the account) is kept and reported as `accountPayment: true`. `saleDateTime` is site-local: Mindbody sends the site's date with a UTC time of day, so the time is converted and the date kept; the call fails if the site zone cannot be resolved (D-11). Do not convert it again. No per-session value is computed.

### `getClientCompleteInfo`
A client's whole wallet in one call (`GET /client/clientcompleteinfo`): the client record with `AccountBalance`, purchased services, contracts, memberships and arrival programs. Use it instead of four separate reads.

By default only services **expiring on or after today** are returned (observed API behaviour; the spec claims a purchase-date window). Pass `startDate: "2000-01-01"` to include expired purchase history.

**Parameters:**
- `clientId` (required): Client ID
- `requiredClientData` (optional): array of `Services`, `Contracts`, `Memberships`, `ArrivalPrograms` — collections to return; omit for all four. Other values are rejected, because the API ignores them silently and returns every collection
- `showActiveOnly` (optional): `true` keeps only services that can pay now (`current: true`)
- `startDate` (optional): include services expiring on or after this ISO date

**Returns:** `{ client: { id, firstName, lastName, accountBalance, notes, yellowAlert, redAlert, clientRelationships }, services, contracts, memberships, arrivals }`. The last four `client` fields are as in [`getClients`](#getclients), including the rule not to show notes and alerts to clients. `arrivals[].locations` carries `{ id, name }`, where `name` is `undefined` if the location catalogue does not hold the id. See [`docs/API.md`](API.md#getclientcompleteinfo) for the fields, the parameters the tool does not send and the probe evidence behind each choice.

## 💰 Sales & Commerce

### `getServices`
Get available services (class packages, memberships).

**Parameters:**
- `programIds` (optional): Filter by programs
- `sessionTypeIds` (optional): Filter by session types
- `locationId` (optional): Filter by location
- `classId` (optional): Services for specific class

**Returns:** `{ services: [{ id, name, price, onlinePrice, taxIncludedAmount, taxRate, programId, count, expirationUnit, expirationLength, membershipId, priority }], totalServices }`. `taxIncludedAmount` is the amount of tax already in `price` (the spec's `TaxIncluded` is a number, not a flag). `priority` is the string `High`, `Medium` or `Low`. A service has no session type or prerequisite of its own (C-19).

### `updatePricingOption`
Change one pricing option's name, price, online price, sell-online setting or discontinued setting (`POST /pricingoption/updatepricingoption`). Write tool: hidden from `tools/list` and refused on `tools/call` in read-only mode, before any request. `MCP_BOOKING_EDITORS` does not grant access to it.

Treat a price change as affecting every later sale as soon as it saves, for every service linked to the option. This is a precaution: no change has been observed yet. The endpoint has no `Test` field, so there is no dry run.

**Mindbody refused every live call (E-13):** on production it answered `DeniedAccess`, "This method belongs to a restricted domain", to both the shared source login and the owner's own sign-in, so the integration probably needs Mindbody to grant access before this tool can change anything. No effect of the endpoint has been observed. In particular, it is not known what it does to existing contracts, contract templates and autopays that use the option. The tool does not ask for them to be updated.

**Parameters:**
- `pricingOptionId` (required): `services[].id` from `getServices`
- `name` (optional): Not blank, at most 100 characters
- `price`, `onlinePrice` (optional): 0 or more, at most two decimals. The one not given is not sent, and the second read checks that it did not move (whether Mindbody leaves it alone is unverified)
- `currentPrice`, `currentOnlinePrice`: The price you believe Mindbody holds now. Required with `price` and `onlinePrice` respectively, held to the same format, and checked whenever given
- `sellOnline`, `discontinued` (optional): Booleans

Give at least one field to change. Only the fields given are sent, with the `ProductId` of the option as read.

**Refused with no POST:** invalid arguments, including `test` or any other argument not listed here (before any request); an option not in the list, or a list that could not be read (the message says which); a current price that differs from Mindbody's, which the message shows; an option restricted to certain memberships, or for which Mindbody does not say, because the update might remove the restriction; and an ID that another option also uses as its `Id` or `ProductId`.

**Returns:** `{ success, accepted, unchanged, pricingOptionId, productId, pricingOptionName, before, after, otherChanges, warning, message }`. `productId` is the `ProductId` Mindbody listed for the option, which the update is sent with. `before` and `after` hold only the requested fields. The option is read again after the POST, and `success` is true only when that read shows the requested values and every other field as it was. `otherChanges` lists other fields that moved, as `{ field, before, after }` with Mindbody's field names, and `not returned by Mindbody` where a read left the field out; on a site with tax-inclusive prices, `TaxIncluded` may follow a new price and is still reported this way. `warning` says when the price and online price were the same and now differ. `unchanged: true` means the option already had these values and no update was sent.

`accepted: true` with `success: false` means Mindbody took the request but the second read failed, no longer lists the option, or is not as expected. Both reads ask for discontinued options, and one discontinued in the web admin was still listed (E-13). If one does disappear after `discontinued: true` the message says that may be expected. A 5xx or lost response is never retried, and the message says the outcome is unknown and how to check it. `getServices` leaves out discontinued options and does not show `sellOnline`, so check those two in the Mindbody web admin.

### `resolveCheckoutService`
Pick the single-visit service that a staff member's charging level books for a session type, from the local [pricing map](API.md#pricing-map-checkout-service-by-stylist-title), and check it against the live catalogue.

**Parameters:**
- `staffId` (required): Staff ID of the stylist performing the session
- `sessionTypeId` (required): Session type ID of the appointment
- `locationId` (optional): Location ID

**Returns:** `{ status: 'resolved', staffId, sessionTypeId, tier, chargesAs, serviceId, serviceName, price, mapVersion }`. `tier` is their seniority; `chargesAs` is the level whose price was used. Pass `serviceId` as the cart item's `metadata.id` in `checkoutShoppingCart`. Any other `status` (`map_absent`, `map_invalid`, `no_tier`, `no_service_mapping`, `service_not_in_catalogue`, `service_not_single_visit`) comes with a `reason` and means stop and ask; never guess a title.

### `getPricingMap`
Read the local pricing map with live staff names. Takes no parameters.

**Returns:** `{ status: 'ok', mapVersion, tiers, staff: [{ staffId, name, tier, chargesAs, inLiveStaff }], sessionTypeServices: [{ sessionTypeId, services }] }`. `services` maps a title to a service ID. `inLiveStaff: false` with a null `name` marks someone no longer on the staff list. With no usable map: `{ status: 'absent' | 'invalid', reason, tiers }`.

### `setStylistTier`
Set or clear one staff member's title in the local pricing map. Writes a local file, not Mindbody, but read-only mode still hides it.

**Parameters:**
- `staffId` (required): Must be on the live staff list
- `tier` (required): `emerging`, `stylist`, `senior`, `creative`, `director` or `master`, or `null` to clear. This is their seniority
- `chargesAs` (optional): The level whose prices they charge, from the same list. Omitted, a separate level already stored is kept; otherwise they charge at `tier`. `null` makes them charge at `tier`

**Returns:** `{ status: 'updated', staffId, name, old, new, oldChargesAs, newChargesAs, mapVersion }`. `old` and `new` are the seniority. Refused when `MINDBODY_SITE_ID` or `MINDBODY_PRICING_MAP_DIR` is unset, the map is invalid, or the file changed since it was read. After a conflict, read the map again and retry.

### `getSessionTypePricingOptions`
List the single-visit services offered for a session type, to choose values for `setSessionTypeService`.

**Parameters:**
- `sessionTypeId` (required): Session type ID
- `locationId` (optional): Location ID

**Returns:** `{ sessionTypeId, options: [{ serviceId, name, price, count, suggestedTier }], currentMapping, mapStatus }`. `suggestedTier` is a guess from the service name and may be `null`; confirm it before storing it. `currentMapping` is `null` when there is no usable map.

### `setSessionTypeService`
Set or clear the single-visit service that a charging level books for a session type. Writes the same local file as `setStylistTier`, with the same refusals.

**Parameters:**
- `sessionTypeId` (required): Session type ID
- `tier` (required): One of the titles above, as a charging level
- `serviceId` (required): Service ID, or `null` to clear. It must be offered for the session type in the live catalogue, and packs are refused
- `locationId` (optional): Location ID

**Returns:** `{ status: 'updated', sessionTypeId, tier, old, new, serviceName, mapVersion }`.

### `getPackages`
Get class package options.

**Parameters:**
- `locationId` (optional): Filter by location
- `packageIds` (optional): Specific packages
- `sellOnline` (optional): Only packages that can be sold online

**Returns:** `{ packages: [{ id, name, discountPercentage, sellOnline, classCount, price, services, products }], totalPackages }`. A `Package` has no price or count of its own (C-20), so `classCount` and `price` are sums over its `services[]`, `price` before `discountPercentage`; both are `undefined` when it has no services. There is no package-level online price: each service carries its own `onlinePrice`. `GET /sale/services` is the authoritative per-service price.

### `getProducts`
Get retail products (mats, blocks, apparel).

**Parameters:**
- `productIds` (optional): Specific products
- `searchText` (optional): Search products
- `categoryIds` (optional): Filter by category
- `sellOnline` (optional): Online products only

**Returns:** `{ products: [{ id, name, price, onlinePrice, description, longDescription, categoryId, subCategoryId, color, size, taxIncludedAmount, taxRate }], totalProducts }`. `description` is `ShortDescription`. The API returns category ids, not names (C-21); resolve a name with `GET /sale/categories`. `taxIncludedAmount` is the tax already in `price`.

### `getContracts`
Get membership contract types.

**Parameters:**
- `contractIds` (optional): Specific contracts
- `soldOnline` (optional): Online contracts only
- `locationId` (optional): Filter by location

### `checkoutShoppingCart`
Process a complete purchase transaction.

**Parameters:**
- `clientId` (required): Client ID
- `items` (required): Cart items, each `{ item: { type, metadata }, quantity, appointmentIds?, discountAmount?, appointmentBookingRequests? }`
  - `item.type`: `Service`, `Product`, `Package` or `Tip`.
  - `item.metadata`: `{ id }` for `Service` (pricing option ID), `Product` and `Package`; `{ amount }` for `Tip`. Only that key is sent. Any other key, such as `price` or `name`, is dropped without error.
  - `discountAmount` (optional, per item): Amount taken off the item, sent as `DiscountAmount`. Must be a non-negative number, or the whole checkout is refused before anything is sent. Omitted, no `DiscountAmount` is sent. Mindbody ignores it for packages. The discount shows in the result's `shoppingCart.discountTotal` and `grandTotal` only; a line's `discountAmount` is as Mindbody reports it (0 on the sandbox) and its `total` is `price × quantity` before discount.
  - `appointmentBookingRequests` (optional, per item, pricing option items only): New appointments to book and pay for with this item, sent as `AppointmentBookingRequests`. Each entry has `staffId`, `locationId`, `sessionTypeId`, `startDateTime` (site-local `yyyy-mm-ddThh:mm:ss`) and optional `notes`. `notes` is sent as `Notes` but **Mindbody ignores it**: the spec does not define it for this object, and the sandbox books the appointment with no notes. Use `updateAppointment` to add notes. No ownership guard applies: these create appointments.
  - `appointmentIds` (optional, per item): Existing appointment IDs this item pays for. Checkout reconciles them, linking the sale to the booked appointment. The response lists the reconciled IDs on each cart item as `appointments`. Every ID is verified to belong to `clientId` (same lookup as `cancelAppointments`) before anything is sent; if any fails, or the lookup cannot run, the whole checkout is refused and nothing is charged.
- `payments` (required): Payment methods, each `{ type, metadata: { amount, ... } }`. `type` is `Cash`, `Check`, `CreditCard`, `Comp`, `Custom` or `StoredCard`.
  - `Custom`: `metadata` is `{ amount, id }`, where `id` comes from `getCustomPaymentMethods`. A `Custom` payment without a positive integer `id` refuses the whole checkout before anything is sent.
  - `Cash`/`Check`: optional `notes`. `StoredCard`: `lastFour`.
- `inStore` (optional): In-store purchase
- `promotionCode` (optional): Discount code
- `sendEmail` (optional): Send receipt (default true)
- `locationId` (optional): Location ID
- `test` (optional, default false): Dry run, sent as `Test: true`. Mindbody validates the cart and returns its totals but records no sale; omitted or false, `Test` is never sent. A non-boolean `test`, `sendEmail` or `inStore` refuses the checkout before any request (the same rule for every write tool: [`docs/API.md`](API.md#dry-run)). Every guard above still runs and refuses before any request. Mindbody does **not** check payments in test mode (sandbox: Cash 107 against a total of 100 passed), so the tool compares the sum of `payments[].metadata.amount` with `GrandTotal` in whole cents and returns `success: false` with both figures on a mismatch. The result carries `dryRun: true` and never the response's `SaleId`, which names no recorded sale in test mode.

**No per-sale price override.** Each item sells at its catalogue price. The Mindbody REST API has no field that sets a different price for one sale (22 candidate keys were ignored on the sandbox), and `discountAmount` can only lower a price. Record a sale that needs another price, including any 0-priced, hourly-billed option, in the Mindbody web app; a client purchases read can then confirm it. Evidence: [`docs/API.md`](API.md#no-per-sale-price-override).

### `getCustomPaymentMethods`
List the site's custom payment methods (`GET /sale/custompaymentmethods`). Takes no parameters; every page is fetched.

**Returns:** `{ paymentMethods: [{ id, name }], totalPaymentMethods }`. The back office shows only names; a `Custom` checkout payment needs the `id`. The `-99` sandbox reports `TotalResults: 0` alongside its rows (2026-10-28), so this tool ignores the reported total and counts the rows.

### `getSales`
Read-only sales history (`GET /sale/sales`, every page fetched, list key `Sales`). Answers "which staff sold retail products": `SalesRepId` is the rep Mindbody credits at checkout.

**Parameters** (all optional):
- `startDate`, `endDate`: YYYY-MM-DD, site-local. Given only one of `startDate` and `endDate`, it covers that one day. With neither: the 1st of the current month through today in the site's zone. Sent as `StartSaleDateTime` `T00:00:00` and `EndSaleDateTime` `T23:59:59`.
- `productsOnly`: keep only retail items (`IsService: false`) and drop sales left with no items
- `salesRepIds`, `clientIds`: filters applied client-side (the endpoint has none)
- `summaryOnly` (default false): leave out `sales` and return `byClient: [{ clientId, saleCount, serviceTotal, productTotal, accountTopUpTotal }]`, highest `serviceTotal` first, returned lines excluded. Use it for a month of a busy site, whose full list is too large for one tool result
- `matchAppointments` (default false): also read `GET /appointment/staffappointments` for the same range and credit each product sale to the staff on every appointment the same client had on the same site-local day

**Returns:** `{ startDate, endDate, sales: [{ id, saleDateTime, salesRepId, clientId, locationId, items: [{ id, description, isService, categoryId, contractId, isAccountTopUp, unitPrice, quantity, totalAmount, returned }], payments: [{ id, amount, method, type }] }], totalSales, bySalesRep: [{ salesRepId, staffName, saleCount, productItemCount, productTotal }] }`. With `matchAppointments`, also `byAppointmentStaff` (same shape, keyed `staffId`), `unmatchedProductSales` and `appointmentMatchNote`. Tip lines (a non-service item described `Tip`; v6 has no tip flag, and `CategoryId` is site-specific, so the description is the only test) are dropped from `items` and every summary, and a sale that was only a tip is dropped. Gift cards stay. `isAccountTopUp` is `true` on an `Account Balance Adjustment` line, which Mindbody flags `IsService`: it is money added to the client's account, not revenue, and counting it doubles the total when the balance is spent. The API has no flag for it, so the description is the only test. `contractId` is present when the line is a contract instalment: its amount is one payment, not the price of the whole package. A null `salesRepId` means Mindbody recorded no rep. Summaries count product lines only and skip returned lines; `saleCount` counts every sale for the rep. `saleDateTime` is site-local: Mindbody sends the site's date with a UTC time of day and a `Z`, so the time is converted and the date kept, and the call fails if the site zone cannot be resolved. Do not convert it again. The API's date filter matches the sale date only (`docs/mindbody-spec-discrepancies.md` D-11). The endpoint's `TotalResults` counts sale-payment pairs, not sales (D-12), so it is ignored: paging ends on the first short page and `totalSales` counts the sales returned. Staff names come from one cached `GET /staff/staff`. The appointment match is a correlation, not a record: a client seen by two staff that day credits both.

### `getTopClientsByStaff`
Each team member's highest-spending clients, ranked by service spend with that person. It reads every page of `GET /sale/sales` and `GET /appointment/staffappointments` for the range, then `GET /client/clients` for the names of the listed clients. Read-only.

**Parameters** (all optional):
- `startDate`, `endDate`: YYYY-MM-DD, site-local. Given only one, it covers that one day. With neither: the last 365 days through today in the site's zone.
- `staffLimit` (default 12, 1 to 100): how many team members, highest credited service sales first
- `clientsPerStaff` (default 5, 1 to 50): how many clients for each
- `staffIds`: rank only these team members
- `excludeClientIds`: leave these clients out of the lists. Their sales still count in the team member's total
- `excludeDescriptions`: also ignore lines whose description contains any of these texts, ignoring case

**What counts.** Service lines at `TotalAmount`, so after discounts. Returned lines, tips, account top-ups and payments, gift cards, late fees and shipping fees are left out. Each line counts on the day it was charged, so a package bought outright counts in full that day, while a contract billed in instalments counts one instalment at a time, often on days with no visit. A negative line that is not marked returned is netted off. Spend belongs to the client who paid.

**Who is credited.** Mindbody does not record who earned a service sale, so each line is credited from the same client's `Completed` or `Arrived` appointments on the same site-local day:

1. One team member that day: they get every service line. An appointment with no staff ID counts as another, unknown person, who is never credited.
2. Several: the candidates are narrowed in turn by an appointment with exactly the line's name, by one whose name the line starts with, by service types that unambiguous days in the range show being sold under that line name, by the closest shared wording, and by who has been credited that service before. The learned clues need three different client days. Numbers and durations are ignored when wording is compared, and a line with no description is credited only on a day with one team member.
3. Still tied, or no completed appointment that day: nobody is credited.

**Returns:** `{ startDate, endDate, staff: [{ staffId, staffName, serviceTotal, payingClients, clients: [{ rank, clientId, clientName, serviceSpend, visitDays, siteServiceSpend, siteProductSpend, lastVisit }], couldAlsoQualify: [{ clientId, serviceSpend, uncreditedSpend }] }], coverage: { scope, serviceTotal, creditedTotal, creditedPercent, uncreditedSharedDay, uncreditedNoVisitThatDay, uncreditedNoClientOnSale }, warning? }`. `coverage` is always for the whole site, whatever the filters, and measures how much was assigned, not how accurately; `creditedPercent` compares absolute amounts. If the service names cannot be read the call fails; if only the client names cannot, the ranking comes back without them and `warning` says so. A team member with only tied sales is listed with a `serviceTotal` of 0. `couldAlsoQualify` lists clients whose tied lines could lift them to the last listed place. `siteServiceSpend` and `siteProductSpend` cover every team member, and `lastVisit` is the client's last completed visit in the range.

### `getSale`
Read exactly one sale by id (`GET /sale/sales`, every page fetched, list key `Sales`). The parameters are required and always sent together:

- `saleId`: the sale ID
- `date`: the sale's site-local day (YYYY-MM-DD; a real calendar day, not a date-time)

**Why the day is required.** `SaleId` is a documented filter and is honoured, but without `StartSaleDateTime`/`EndSaleDateTime` the API searches only a recent window: a real sale from weeks earlier comes back as an empty `{Sales: [], TotalResults: 0}` with HTTP 200, while the same id with the day's `T00:00:00`–`T23:59:59` bounds returns it (`docs/mindbody-spec-discrepancies.md` D-15). The tool therefore always sends `SaleId` with those bounds, filters the rows to the exact id, and throws a not-found error naming the id and day when the pair matches nothing. It also refuses an ambiguous response carrying that id twice.

**Returns:** `{ sale: { id, saleDateTime, salesRepId, clientId, locationId, purchasedItems, payments } }`. `purchasedItems` and `payments` are the API's arrays unchanged, including tip and returned lines (unlike `getSales`, which drops tips and summarises). `saleDateTime` is site-local: Mindbody sends the site's date with a UTC time of day and a `Z`, so the time is converted and the date kept (D-11); do not convert it again.

The same helper is callable from a script: `op run --env-file ~/.config/mindbody/sandbox.env -- bun run scripts/get-sale.ts <saleId> <YYYY-MM-DD>`. The script has no sandbox site guard, so use the sandbox references by default and the prod references only for a deliberate read-only production lookup.

### `purchaseContract`
Purchase a membership/contract.

**Parameters:**
- `clientId` (required): Client ID
- `contractId` (required): Contract type ID
- `startDate` (required): Start date
- `firstPaymentOccurs` (optional): Payment timing
- `promotionCode` (optional): Discount code
- `locationId` (optional): Location ID
- `useAccountCredit` (optional): Bill the client's account balance. **The only way to make this tool succeed.** The API refuses the request unless one of CreditCardInfo, StoredCardInfo, UseDirectDebit or UseAccountCredit is present, and this server deliberately exposes only the last — it takes no card or bank details. The flag is accepted against a zero balance, so the contract commits and the charge is left on the client account.

Returns `success`, `message`, `clientContractId` (the id of the ClientContract that was created), `contractId`, `locationId`, `totals` and `paymentProcessingFailures`.

**A payment failure is `success: false`, but the contract may already exist.** Whenever `paymentProcessingFailures` is not empty, `success` is `false`, with `clientContractId` when Mindbody returned one and `null` when it did not. Check `getClientContracts` before retrying, or the client may be sold the contract twice.

This tool commits for real: v6's `Test` dry-run flag is not exposed. See [`tests/live/README.md`](../tests/live/README.md) for what that leaves behind.

## 🏢 Site & Location Management

### `getSites`
Get business/site information for the site this server operates on.

**Parameters:**
- `siteId` (optional): Explicit site ID to query. Overrides the configured default `MINDBODY_SITE_ID`, except in a sandbox launch (see below).

**Returns:** `{ site }` with details, payment settings, branding and IANA timezone, or `{ error, availableSites }` and no `site`. `totalLocations` is left out when `siteId` names a site other than `MINDBODY_SITE_ID`, because locations are always read from the configured site.

**Multi-site policy.** The lookup sends `SiteIds` for the chosen site, and the result must resolve to exactly one site. When the API key reaches more than one site and neither a default (`MINDBODY_SITE_ID`) nor an explicit `siteId` picks one, no site data is returned; `availableSites` lists the reachable IDs and names so the operator can choose. The server never falls back to the first site returned. The site timezone used for date handling follows the same selection.

**Sandbox launches.** `dev:sandbox`, the sandbox sidecar profile and `launch:sandbox` set `MINDBODY_RESTRICT_TO_CONFIGURED_SITE=true`. An explicit `siteId` other than the pinned `-99` is then refused before any request, so a multi-site API key cannot read another site's record.

### `getLocations`
Get all studio locations.

**Returns:** Locations with addresses, hours, amenities, coordinates

### `getPrograms`
Get programs offered (Yoga, Pilates, Barre, etc.).

**Parameters:**
- `scheduleType` (optional): Filter by type (Class/Enrollment/Appointment)
- `onlineOnly` (optional): Online programs only

### `getResources`
Get resources (rooms, equipment).

**Parameters:**
- `sessionTypeIds` (optional): Filter by session type
- `locationId` (optional): Filter by location
- `startDateTime` (optional): Available from
- `endDateTime` (optional): Available until

### `getSessionTypes`
Get session types (class formats, appointment types).

**Parameters:**
- `programIds` (optional): Filter by programs
- `onlineOnly` (optional): Online sessions only

### `getStaffSessionTypes`
Get the session types one staff member is set up for, with that person's own appointment length. `getSessionTypes` returns only the site's default length. Read-only: `GET /staff/sessiontypes`.

**Parameters:**
- `staffId` (required): One staff ID, from `getStaff`
- `programIds` (optional): Filter by programs, with IDs from `getPrograms`. This is the way to narrow the list to one kind of service
- `onlineOnly` (optional, default false): Only session types that can be booked online

**Returns:** `{ staffId, sessionTypes, totalSessionTypes }`. Each session type has `id`, `name`, `type`, `timeLength`, `prepTime` and `finishTime` (minutes), `numDeducted`, `programId`, `category`, `categoryId`, `subcategory` and `subcategoryId`. `totalSessionTypes` counts the rows returned. `prepTime` and `finishTime` can be `null`.

**`type` comes from the program when Mindbody does not give one.** In a production check of one staff member Mindbody sent `Type: "All"` on every row, although all of them were appointments (E-9 in [`mindbody-spec-discrepancies.md`](mindbody-spec-discrepancies.md)). For those rows the tool returns the `ScheduleType` of the row's program, from `GET /site/programs` (cached for 60 minutes). A specific type from Mindbody is returned as sent. `type` is missing when the program is not listed or the programs cannot be read. There is no filter by type; use `programIds`.

**Pay rates are left out.** Mindbody also sends `PayRateType` and `PayRateAmount`. The tool drops both, because they are one person's pay.

**Permission.** The signed-in Mindbody user needs the `ManageStaffPayRates` permission. Without it the call fails with Mindbody's own message, `User needs to have ManageStaffPayRates permission. (Code: DeniedAccess)`. On production this came as HTTP 400, not an empty list (E-9).

### `assignStaffSessionType`
Assign one staff member to one appointment service, change their times for it, or remove the assignment (`POST /staff/assignsessiontype`). One staff member and one service per call. Write tool: hidden from `tools/list` and refused on `tools/call` in read-only mode, before any request. `MCP_BOOKING_EDITORS` does not grant access to it.

**Checked on production with a test staff profile (E-12 in [`mindbody-spec-discrepancies.md`](mindbody-spec-discrepancies.md)):** assigning, changing one time, a time of `0`, removing and assigning again. There is no dry run, because the endpoint has no `Test` field.

**Assigning someone decides what they are paid for that service.** The tool has no pay parameters, sends no pay fields and never returns pay.
- **A new assignment needs its pay rate set in Mindbody.** On the test profile, which had no other assignments, it started with no pay. The spec says it takes the staff member's default pay rate; that profile's default was not compared.
- Changing one time on an active assignment kept its pay rate and its other times.
- **Assigning a removed service again brought back its old pay rate and its old times.** Check the rate, and send the times if the old ones are wrong.

When a request to assign a service that was not on the active list may have been applied, `payWarning` says to check and set the pay rate in Mindbody.

**Parameters:**
- `staffId` (required): One staff ID, from `getStaff`
- `sessionTypeId` (required): From `getSessionTypes`. It must be an appointment
- `active` (required): `true` assigns the service or updates its times. `false` removes the assignment
- `timeLength`, `prepTime`, `finishTime` (optional): Whole minutes, 0 or more. A time left out is not sent, and `0` is sent as `0`. Not allowed with `active: false`

**Refused with no POST:** any other argument, including a pay field; an ID or time that is not a valid whole number; times with a removal; a session type that is not on the site or is not an appointment; and a failed lookup, which is reported as "could not be checked". When Mindbody gives a session type's `Type` as `All`, the `ScheduleType` of its program decides.

**Returns:** `{ success, outcome, staffId, sessionTypeId, sessionTypeName, wasActiveBefore, before, after, payWarning, message }`. `before` and `after` are `{ timeLength, prepTime, finishTime }`, and a missing one means the assignment was not on the active list, but only if that read succeeded: `after` is also missing when the read-back failed or the outcome is `unknown`, and neither is given when a check failed before the write.

| `outcome` | `success` | Meaning |
|---|---|---|
| `changed` | true | Saved, and a fresh read matches |
| `unchanged` | true | Already as requested, so no write was sent |
| `refused` | false | Nothing was changed: the tool or Mindbody refused it |
| `unconfirmed` | false | Mindbody accepted it, but the read-back failed or differs, or Mindbody answered for a different staff member or service. An answer without a list, or with rows that cannot be matched to an ID or belong to someone else, counts as a failed read |
| `unknown` | false | A 5xx or a lost response. Never retried. Check with `getStaffSessionTypes` |

A time that was left out must stay as it was on an existing assignment; if it moved, the result is `unconfirmed`. A new assignment made without times read back as `null` for all three. Mindbody stores `0` separately, so the two count as different, although the web admin shows both as `0`. Which length Mindbody books when `timeLength` is `null` is not known. If a `0` ever reads back as `null`, the result is `unconfirmed`.

**Error text.** Details from Mindbody are left out when they contain a number or a pay word, because they could show someone's pay. An unknown staff ID is reported as such.

**Permission.** The signed-in Mindbody user needs `ManageStaffPayRates`. Without it nothing is written, and the message names the permission. For a staff member who is not set up to take appointments, Mindbody refused both a new service and a previously removed one with `Staff must be able to do appointments`. Changing a service that is still active for such a person was not tried.

### `getStaff`
Get all staff members.

**Parameters:**
- `staffIds` (optional): Specific staff IDs
- `filters` (optional): Apply filters
- `sessionTypeIds` (optional): Staff for session types
- `locationIds` (optional): Staff at locations

### `getSignedInStaff`
Report the staff identity behind the current Mindbody credential. Takes no parameters.

It reads the signed-in login's email from `/connect/userinfo` with the current bearer token (the source login with the shared credential, the caller's stored token with `oauth`), then reads `GET /staff/staff` (cached 60 minutes) and matches rows by `Email`, case-insensitively after trimming. In shared mode, Mindbody accepting a v6 `/usertoken/issue` token at `/connect/userinfo` is unverified (only OAuth access tokens were measured); the hosted rollout (#170) checks it.

**Returns:** `{ staffId, firstName, lastName, displayName, email, siteId, userType, matchCount: 1 }` when exactly one row matches; `userType` is omitted when the bearer token is not a decodable JWT. With zero or several matches it returns `{ siteId, userType, matchCount, reason }` and no ID, never a guess. It never returns another staff member's email or name.

### `getTeacherSchedule`
Get a teacher's complete schedule.

**Parameters:**
- `teacherName` (required): Teacher's name
- `startDate` (optional): Start date (YYYY-MM-DD)
- `endDate` (optional): End date (YYYY-MM-DD)

Given only one of `startDate` and `endDate`, it covers that one day. With neither, it covers today through 7 days ahead in the site's zone.

**Returns:** Detailed schedule with classes, locations, and availability

### `getActivationCode`
Get the site activation code. Takes no parameters.

## 📆 Appointments

### `getStaffAppointments`
View appointments. Every filter is optional. Given only one of `startDate` and `endDate`, it covers that one day. With neither, it covers today through seven days out in the site's zone.

**Parameters:**
- `staffIds` (optional): Staff member IDs
- `locationIds` (optional): Filter by location
- `startDate` (optional): Start date (YYYY-MM-DD)
- `endDate` (optional): End date (YYYY-MM-DD)
- `appointmentIds` (optional): Specific appointment IDs
- `clientId` (optional): A single client ID (not a list)
- `summaryOnly` (optional, default false): Return `{ totalAppointments, byStaff: [{ staffId, staffName, total, byStatus }] }` instead of the rows. Use it for counts over a week or more of a busy site, whose full list is too large for one tool result

A range longer than two weeks with no `clientId`, `staffIds` or `appointmentIds` is read from Mindbody one week at a time, several weeks at once, so rows come back week by week. A range holding more than 15,000 appointments is refused with an error unless `summaryOnly` is set.

Each row's `clientServiceId` is the purchased service that pays for the appointment. It matches a service `id` in
`getClientCompleteInfo` (pass a past `startDate` to include used-up services), which gives the purchase date and session count, and is absent when nothing has paid yet. To value a visit paid from a package, read the price with `getClientPurchases` on that purchase date and divide by the count, unless the line has a `contractId`.

### Booking changes on a remote read-only server
When `MCP_BOOKING_EDITORS` names the caller (see [Configuration](CONFIGURATION.md#booking-changes-for-named-people)), `addAppointment`, `updateAppointment` and `cancelAppointments` are listed for that person in a narrower form. Other callers do not see them and are refused.

**Two calls.** Without `confirmationCode`, the tool reads the client, service, staff member, location and the client's other appointments that day, sends Mindbody a dry run (`Test: true`) for a new booking or a cancellation, and returns `{ success, saved: false, preview, confirmationCode, message }`. With the same details and that code, it reads everything again and makes the change. A code works once, for five minutes, for the same caller and the same details. If the appointments shown have changed since, the change is refused. The code proves a preview was made, not that a person agreed: keep the chat app's own approval prompt on.

**No dry run for `updateAppointment`.** Mindbody saves an edit even with `Test: true` (D-18), so its preview sends nothing and rests on this server's own checks. The message says that Mindbody may still refuse the change when it is confirmed.

**Accepted.** `addAppointment`: `clientId`, `staffId`, `locationId`, `sessionTypeId`, `startDateTime`, `resourceId`, `notes`. `updateAppointment`: `clientId`, `appointmentId`, `staffId`, `sessionTypeId`, `startDateTime`, `endDateTime`, `resourceId`, `notes`, and `execute` with `confirm` or `unconfirm`. `cancelAppointments`: `clientId`, `appointmentIds`, always as a normal cancellation even inside a late-cancel window. Any other argument is refused, `sendEmail`, `applyPayment`, `lateCancel` and `test` included. Emails and payments are always sent as `false`; Mindbody would otherwise apply a payment to a new appointment by default.

**Double booking.** The same service at the same start is refused for a client. A different appointment covering the new start gives a `warning` in the preview. All the guards of the full tools below still run.

**Chair or room.** `resourceId` is one id from `getResources`. Mindbody's `ResourceRequired` flag on the service decides whether one is needed. For a service that needs one, a new booking or a change of staff member without `resourceId` uses the one resource whose name contains the staff member's name; if it is taken, or there is no single match, the change is refused and the refusal lists the options. For a service that does not, none is added. A move keeps its resource: if that is taken, a service that needs one is refused and any other gets a `resourceWarning`. A `resourceId` that is taken is allowed with a `resourceWarning`. The preview names the resource and lists when it is already booked that day. "Taken" compares against the new end time, the length of the existing appointment, or the service's default length.

**Result of a confirmed change.** `saved: true`, `saved: false` (nothing was sent), or `saved: 'unknown'` when Mindbody refused, failed or did not answer: read the appointments back before doing anything else.

### `addAppointment`
Book a new appointment.

**Parameters:**
- `clientId` (required): Client ID
- `staffId` (required): Staff member ID
- `locationId` (required): Location ID
- `sessionTypeId` (required): Service type ID
- `startDateTime` (required): Start time (ISO format)
- `notes` (optional): Appointment notes
- `test` (optional, default false): Dry run, sent as `Test: true`. Mindbody validates the booking and saves no appointment; the result has `dryRun: true` and no `appointment`. Refused with `sendEmail` or `applyPayment`. Observed on `-99` (2026-11-27, E-6)

When Mindbody accepts the booking but sends no appointment details (no appointment, or one without an ID), the result is `success: true` with no `appointment` and no `dryRun`, and the message says so. Look the appointment up with `getStaffAppointments` (`clientId`, and the booking date as `startDate` and `endDate`) before booking again: a repeat could book the client twice.

### `updateAppointment`
Update an existing appointment: reschedule, change staff, session type or notes, or apply a status action. Rescheduling is an update with a new `startDateTime`. This tool does not cancel; use `cancelAppointments`.

**Parameters:**
- `clientId` (required): Client ID who owns the appointment. Ownership is verified before anything is written.
- `appointmentId` (required): Appointment ID
- `startDateTime` (optional): New start date/time (reschedule)
- `endDateTime` (optional): New end date/time
- `staffId` (optional): Change staff
- `sessionTypeId` (optional): Change the session type (service), sent as `SessionTypeId`. A positive integer; anything else is refused before any request. Allowed on `Booked`, `Confirmed`, `Requested` and `Arrived` appointments (the usual case: a wrong service corrected before checkout). Mindbody may reset the end time to the new type's duration; the result returns `startDateTime`, `endDateTime` and `sessionTypeId` from the response. A Mindbody error, such as staff not set up for the new type, is returned unchanged as `success: false`.
- `resourceIds` (optional): Resource IDs
- `notes` (optional): Update notes
- `execute` (optional): Status action: `confirm`, `unconfirm`, `arrive`, `unarrive` or `complete`. `cancel` and `latecancel` are refused with no API call.
- `sendEmail` (optional): Send email
- `applyPayment` (optional): Apply a current applicable client service from that client's account
- `test` is not accepted: `test: true` is refused before any request, because Mindbody saves the update anyway (D-18).

**Guards.** All are checked before any write, and none can be skipped by omitting an argument:
- `clientId` must be a non-empty string and `appointmentId` a positive integer.
- Ownership: the appointment must belong to `clientId`, checked with the same `GET /appointment/staffappointments` lookup `cancelAppointments` uses. Someone else's appointment, or one outside the lookup window (a year back through two years ahead, so a finished appointment can still be annotated), is reported as "not found for this client".
- Status: one table decides every status × action pair ("Appointment status table" in `docs/API.md`, code `src/tools/appointmentStatus.ts`). A `Cancelled`, `LateCancelled` or `None` appointment, or one with a status outside the spec's enum, accepts no update at all. A `Completed` or `NoShow` one accepts no status action (`confirm`/`unconfirm` included), no `applyPayment`, no reschedule and no `sessionTypeId` change (it has been checked out, so a new service would desync the sale) — but notes, staff and resources are still fine, because staff do annotate a finished appointment. `Booked`, `Confirmed`, `Requested` and `Arrived` accept every update.
- Timing: `execute: complete` needs the appointment to have started, compared in the site's timezone. `arrive`/`unarrive` are deliberately *not* time-gated: arrival is recorded against a booked appointment, including one booked for a later day. If the site timezone cannot be resolved, nothing is looked up or written.
- `applyPayment` is refused in the same call as a reschedule. It applies a service chosen against the appointment's current time, so move first, pay second; no MCP path reverses a sale. A `sessionTypeId` change is not a reschedule, so it may be combined with `applyPayment`.

**Returns:** `{ success, appointment?, rejected: [{ id, reason }], message }`

When Mindbody accepts the update but sends no appointment details (no appointment, or one without an ID), the result is `success: true` with no `appointment` and no `dryRun`, and the message says so. Look the appointment up with `getStaffAppointments` (`clientId`, the ID in `appointmentIds`, and a `startDate` and `endDate` that cover its date before and after the update) before repeating the update: it may already be applied.

### `cancelAppointments`
Cancel future appointments for one client. This is the only cancel path in the server.

**Parameters:**
- `clientId` (required): Client ID who owns every appointment
- `appointmentIds` (required): 1 to 3 appointment IDs, no duplicates
- `lateCancel` (optional): Record as late cancellations (default false). Refused unless a late-cancel window applies (see [Late-cancel windows](CONFIGURATION.md#late-cancel-windows)), and then only for an appointment starting within that many hours (the v6 spec does not expose the site's window). Appointment rules key on `programId`/`sessionTypeId`: an appointment has no pricing-option id, so a `serviceId` rule ahead of the match refuses
- `sendEmail` (optional): Email the client about the cancellation (default false)
- `test` (optional, default false): Dry run, sent as `Test: true` with `Execute: cancel`. Every guard still runs; nothing is saved and the result has `dryRun: true` with an empty `cancelled` list. Refused with `lateCancel` or `sendEmail`. Observed on `-99` (2026-11-27, E-7)

**Guards.** All are checked before any cancellation is sent:
- One client per call.
- 1 to 3 IDs (`MAX_CANCELLATIONS_PER_REQUEST`), no duplicates.
- Each appointment must belong to `clientId`. Ownership is checked with `GET /appointment/staffappointments` filtered by `ClientId`. An appointment that belongs to someone else, or falls outside the lookup window (today through two years out), is reported as "not found for this client".
- Each appointment must start in the future, compared in the site's timezone (see [Dates and timezones](CONFIGURATION.md#dates-and-timezones)). If that zone cannot be resolved, nothing is written.
- Each appointment's status must allow `cancel` in the status table: only `Booked`, `Confirmed` and `Requested` do. `Cancelled`, `LateCancelled`, `Completed`, `NoShow`, `Arrived`, `None` and unknown statuses are refused. `Arrived` is refused by decision: see "Arrived appointments" in `docs/API.md`.

All-or-nothing: if any ID fails a guard, nothing is cancelled and `rejected` gives the reason for each failing ID. If the verification lookup itself fails, nothing is cancelled. Once the guards pass, cancellations are sent one at a time via `POST /appointment/updateappointment` with `Execute: cancel` (or `latecancel`). If one of those writes fails, the cancellations already made stand: they are listed in `cancelled`, and the failing ID appears in `rejected`.

**Returns:** `{ success, dryRun?, cancelled: [{ id, status, startDateTime }], rejected: [{ id, reason }], message }`

### `cancelClientBooking`
Cancel one booking for one client and choose late or normal. A resolver: it finds the booking and decides, then hands the write to `cancelAppointments`, `cancelEnrollmentVisits` or `removeClientFromClass`, so every guard of those tools still applies. It never calls a write endpoint itself. Code: `cancelClientBookingTool(request, client?, cache?)` in `src/tools/cancelBooking.ts`.

**Parameters:**
- `clientId` (required)
- Exactly one locator: `classId`, `appointmentId`, `visitId`, or `startDateTime` (site-local `YYYY-MM-DDTHH:MM[:SS]`, optionally narrowed by `classScheduleId`)
- `lateCancel` (optional): omitted, the resolver decides; `true` is refused outside the window or when no window applies (before any read when nothing is configured); `false` forces a normal cancel
- `sendEmail` (optional, default false). Passed to whichever tool does the write
- `observeBalance` (optional, default false): read the paying service's `Remaining` and the client's `AccountBalance` before and after the write, and return `impact`

**Resolution.** Reads `getClientSchedule` over the locator's day for `startDateTime`, otherwise today through 30 days (a booking further out is not found). Matched rows whose seat `state` is waitlisted, late-cancelled or signed in, rows already started, or appointments whose status refuses `cancel` in the status table (anything but `Booked`, `Confirmed` or `Requested`, checked before any further read) are not cancellable. Exactly one cancellable match proceeds. None, or more than one, is refused with `candidates` and no write; the message names why each matched row was not cancellable. Routing: `appointment` → `cancelAppointments`, `enrollment` → `cancelEnrollmentVisits` (`visitId`), `class` → `removeClientFromClass` (`classId`), `waitlist` refused.

**Decision.** The booking's window is the first matching `MINDBODY_LATE_CANCEL_WINDOW_RULES` entry, else `MINDBODY_LATE_CANCEL_WINDOW_HOURS` (see [Late-cancel windows](CONFIGURATION.md#late-cancel-windows)); an appointment's program and session type cost one `GET /appointment/staffappointments`, only when rules are set. With `lateCancel` omitted: late when the start is within that window of now (site zone), normal otherwise, and normal when no window applies. Refused, with no write, when a rule cannot be decided or the rules are invalid (for `true` and omitted alike).

**Failures.** The POST is never retried. If it fails, the schedule is re-read once: `outcome: 'cancelled'` when the booking is gone or released, `still-booked` when it is still there, `unknown` when the re-read fails. The re-read is returned as `reconcile`.

**Returns:** `{ success, outcome: 'cancelled'|'still-booked'|'unknown'|'refused', mode?: 'late'|'normal', booking?, candidates?, decision?: { mode, requested, windowHours, windowSource, hoursUntilStart, reason }, receipt?: { tool, endpoint, request, response, error, sentAt, toolResult }, reconcile?: { readAt, booking, error }, impact?, message }`. `receipt.request` is the exact POST body (including `LateCancel`, and `Execute` for appointments); it is `undefined` when the delegate refused before writing. See `docs/API.md` for the field reference.

**Observed forfeit.** With `observeBalance: true`, `impact` is `{ observed, reason?, serviceId, serviceName, remainingBefore, remainingAfter, consumed, accountBalanceBefore, accountBalanceAfter, accountBalanceDelta, readAtBefore, readAtAfter, caveats }`. The paying service is the visit's `ServiceId`, or the appointment's `ClientServiceId` (one `GET /appointment/staffappointments`); `Remaining` and `AccountBalance` come from one `GET /client/clientcompleteinfo` before and one after, so it adds two GETs (three for an appointment). `consumed` is before minus after. It is never a fee: the API has no fee ledger, so `caveats` always says a fee may be posted outside the read window. `observed` is false, with `reason`, when there is no service id, the service is not found, it has no `Remaining` (unlimited), or a read fails; a failed read never fails the cancel. Code: `src/tools/cancelImpact.ts`.

### `getBookableItems`
Find availability windows in which a session could be booked — **windows, not slots**. Each row spans a range (typically 120–750 minutes), so a start must still be validated against `getActiveSessionTimes` before it can be booked.

**Naming:** "bookable items" is only the endpoint and tool name. No response field is called `BookableItems`; the list key is `Availabilities`, and reading `BookableItems` silently yields an empty list. The same `Availabilities` key also appears nested under `StaffMembers[]` from `getScheduleItems`, where it serves schedule display rather than booking discovery. See "getBookableItems" in `docs/API.md` for the distinction and use cases.

**Parameters:**
- `sessionTypeIds` (required): Service types
- `locationIds` (optional): Locations
- `staffIds` (optional): Specific staff
- `startDate` (optional): Search from
- `endDate` (optional): Search until
- `appointmentId` (optional): Appointment ID for rescheduling

Given only one of `startDate` and `endDate`, it covers that one day. With neither, it covers today through 7 days ahead in the site's zone.

**Reads:** only the `Availabilities` list of the response, the one list key `docs/openapi.json` documents for `GetBookableItemsResponse`. Other keys are ignored. All pages are fetched through `fetchAllPages`.

**Returns:** `{ bookableItems: [{ scheduledItemId, staffId, staffName, sessionTypeId, sessionTypeName, locationId, locationName, startDateTime, endDateTime, bookableEndDateTime }], totalItems }`. `bookableEndDateTime` is the last permitted start in the window. There is no `isAvailable` or `isSingleSessionBookable`: Mindbody has neither field, and every returned row is an availability window.

### `getActiveSessionTimes`
Get the active session start times: the business-hours increments at which a session can start. This is not bookable availability; use `getBookableItems` for that. A booking's start must also be one of these times.

**Parameters:**
- `scheduleType` (optional): Type filter (`All`, `Class`, `Enrollment`, `Appointment`; default `All`)
- `sessionTypeIds` (optional): Session types
- `startTime`, `endTime` (optional): Time-of-day window

**Returns:** `{ activeTimes: string[], bySessionType: [{ sessionTypeId, activeTimes }], totalActiveTimes }`. Times are `HH:MM:SS` strings.

### `getScheduleItems`
Get detailed schedule availability.

**Parameters:**
- `locationIds` (optional): Locations
- `staffIds` (optional): Staff members
- `startDate` (optional): Start date
- `endDate` (optional): End date

Given only one of `startDate` and `endDate`, it covers that one day. With neither, it covers today through 7 days ahead in the site's zone.

**Returns:** `{ appointments, availabilities, unavailabilities, totalItems }`. `totalItems` is the number of rows in the three lists together, not Mindbody's `TotalResults`, which counts staff members on this endpoint.

## 🎓 Enrollments (Courses/Workshops)

Mindbody has no enrollment record of its own. An enrollment is a class schedule whose program has `ScheduleType: Enrollment`; each session is a class on that schedule; a client's seat in a session is a visit on the client's schedule. The visit record carries no enrollment marker (`VisitType`/`TypeGroup` are identical for enrollment and drop-in visits on the sandbox), so the tools resolve each visit's class and keep it only when the class's program is an enrollment program. Changing a client's dates has no API operation: cancel the sessions with `cancelEnrollmentVisits`, then `addClientToEnrollment` again with `enrollOpenDates` or `enrollDateForward`.

### `getEnrollments`
List enrollments scheduled at the site (`GET /enrollment/enrollments`, paginated, list key `Enrollments`). Each row is a ClassSchedule; its `id` is the `classScheduleId` that `addClientToEnrollment` takes. Sessions are not included (`Classes` is null on this endpoint); `getClasses` has no enrollment filter, so call it with a date range, `locationIds` and `staffIds` and match the class name.

**Parameters** (all optional; these are the only filters the spec defines):
- `locationIds`, `staffIds`, `programIds`, `sessionTypeIds`, `classScheduleIds`
- `startDate`, `endDate`: given only one of `startDate` and `endDate`, it covers that one day. With neither: today through 365 days ahead in the site's zone

**Returns:** `{ enrollments: [{ id, name, description, courseId, courseName, programId, programName, sessionTypeId, sessionTypeName, staffId, staffName, locationId, locationName, semesterId, startDate, endDate, startTime, endTime, days, allowOpenEnrollment, allowDateForwardEnrollment, isAvailable }], totalEnrollments }`

### `addClientToEnrollment`
Book one client into one enrollment (`POST /enrollment/addclienttoenrollment`). Body field names follow the spec exactly: `ClientId`, `ClassScheduleId` (singular), `EnrollDateForward`, `EnrollOpen`, `Waitlist`, `WaitlistEntryId`, `SendEmail`, `Test`. The sandbox refuses a plural `ClassScheduleIds` with `MissingRequiredFields`.

**Parameters:**
- `clientId` (required)
- `classScheduleId` (required): the enrollment `id` from `getEnrollments`
- `enrollDateForward` (optional): book every session from this site-local date-time on (the enrollment must allow date-forward enrollment); takes priority over `enrollOpenDates`. `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM[:SS]`
- `enrollOpenDates` (optional): book only these session date-times (the enrollment must allow open enrollment), each `YYYY-MM-DDTHH:MM[:SS]`
- `waitlist` (optional, default false), `waitlistEntryId` (optional), `sendEmail` (optional, default false), `test` (optional, default false: validate only)

**Returns:** `{ success, classScheduleId, name, sessions: [{ classId, startDateTime, endDateTime, totalBooked }], message }`. With neither date option the client is booked into the whole enrollment.

**Duplicate guard.** Mindbody books the same client into the same session twice without complaint (verified on the sandbox). Before writing, the tool reads the enrollment's window (`GET /enrollment/enrollments`) and the client's sessions in it; if the client already holds a seat in any session the request would book, nothing is booked and the message lists the held visit IDs. A past or signed-in session counts too, so a client who attended one cannot be booked into the whole enrollment again: book the remaining sessions with `enrollDateForward` or `enrollOpenDates`. Late-cancelled visits and waitlist entries do not count as seats, and `waitlist: true` requests skip the check. The check compares site-local times, so a date in any other format (an offset or `Z`, fractional seconds, a date alone in `enrollOpenDates`) is refused before any request. An enrollment the read does not return holds no seats, so the booking is sent and Mindbody decides.

### `getClientEnrollments`
A client's enrollments with every session they hold, grouped by enrollment. Reads `GET /client/clientschedule` (paginated, `IncludeWaitlistEntries: true`), then `GET /class/classes` by `ClassIds` (paginated, in chunks of 50) to resolve each visit's class. A visit is kept only when its class's `ClassDescription.Program.ScheduleType` is `Enrollment`; drop-in classes and appointments are excluded.

**Parameters:**
- `clientId` (required)
- `startDate`, `endDate` (optional): default today through 365 days ahead in the site's zone, so past sessions appear only when `startDate` is given

**Returns:** `{ enrollments: [{ classScheduleId, name, programId, programName, staffId, staffName, locationId, locationName, semesterId, sessions: [{ visitId, classId, startDateTime, endDateTime, signedIn, lateCancelled, missed, makeUp, isWaitlisted, waitlistEntryId }], totals: { sessions, attended, missed, lateCancelled, waitlisted } }], totalEnrollments, totalSessions }`. `visitId` is what `cancelEnrollmentVisits` takes.

### `cancelEnrollmentVisits`
Cancel 1 to 3 future enrollment sessions for one client, by visit ID, via `POST /class/removeclientfromclass` (`ClientId`, `ClassId`, `VisitId`, `LateCancel`, `SendEmail`). This is the only path that drops a client from an enrollment.

**Parameters:**
- `clientId` (required): owner of every visit
- `visitIds` (required): 1 to 3 visit IDs (`MAX_ENROLLMENT_CANCELLATIONS_PER_REQUEST`), no duplicates
- `lateCancel` (optional, default false; bounded by the late-cancel window as in `cancelAppointments`; rules match the visit's `ProductId`, program and session type), `sendEmail` (optional, default false)

**Guards.** All are checked before any cancellation is sent:
- One client per call; 1 to 3 IDs; no duplicates.
- The site timezone must resolve (see [Dates and timezones](CONFIGURATION.md#dates-and-timezones)); otherwise nothing is written.
- Each visit must be on the client's own schedule (`GET /client/clientschedule`, today through two years out). A visit that belongs to someone else, or is outside that window, is reported as "not found for this client".
- Each visit must be a booked enrollment session: not an appointment (no `ClassId`), not a waitlist entry, and its class must belong to an `Enrollment` program (a drop-in class is refused with a pointer to `removeClientFromClass`).
- Each session must start in the future in the site's zone, and the visit must not already be late-cancelled or signed in. Mindbody's `Missed` flag is not a guard: the sandbox sets it on every future, not-yet-attended enrollment visit.

All-or-nothing: if any ID fails a guard, nothing is cancelled and `rejected` gives the reason per ID. If a lookup fails, nothing is cancelled. Once the guards pass, cancellations are sent one at a time; if one write fails, the ones already made stand and are listed in `cancelled`, and the failing ID is in `rejected`.

**Returns:** `{ success, cancelled: [{ visitId, classId, classScheduleId, startDateTime }], rejected: [{ visitId, reason }], message }`

## Common Use Cases

### Daily Operations
```
"Show me today's yoga classes"
"Check in Sarah Johnson" 
"Book John into the 6pm Vinyasa class"
"Who's on the waitlist for tomorrow's Hot Yoga?"
```

### Staff Management
```
"Get Alexia's teaching schedule this week"
"Find a substitute for Maria's Thursday class"
"Show me which instructors teach Pilates"
"What appointments does Dr. Smith have today?"
```

### Client Services
```
"Add new client Jennifer Wilson"
"What's Michael's attendance this month?"
"Show Sarah's active memberships"
"Get client balance for ID 12345"
```

### Sales Operations
```
"What class packages are available?"
"Show me unlimited membership options"
"Process purchase of 10-class package for Amy"
"What products do we sell online?"
```

### Business Analytics
```
"How many spots available in this week's classes?"
"Show class attendance by instructor"
"Get waitlist counts by class type"
"List all studio locations and hours"
```

### Salon/Spa Appointment Lifecycle
One appointment, followed from booking to checkout. Each step names its tool.
```
"Book Sarah Johnson a 60-minute massage with Lena on Friday at 2pm"
"Move Sarah's Friday massage to 3pm"
"Check Sarah in for her massage"
"Check Sarah out and charge the massage to her card"
"Cancel Sarah's Friday massage"
```
- **Book:** `getBookableItems` finds a window, then `addAppointment` books it (`clientId`, `staffId`, `locationId`, `sessionTypeId`, `startDateTime`). A window is not enough: the start must be one of the session type's active times (`getActiveSessionTimes`), or Mindbody refuses it with `InvalidBookingTime`. Choose a `startDateTime` on one of those times.
- **Reschedule:** `updateAppointment` with a new `startDateTime`.
- **Check in:** `updateAppointment` with `execute: "arrive"` marks the appointment arrived. `addClientArrival` checks the client in at the location. It is a no-op in the live tier by decision, because it consumes a paid visit (see [No-op policy](../tests/live/README.md#no-op-policy)).
- **Check out:** `checkoutShoppingCart`. Pay with the pricing option that covers the appointment: find it with `getServices` filtered by `sessionTypeIds` (an array, e.g. `[sessionTypeId]`), and send that service as the cart item with the booked appointment's ID in `appointmentIds`, so the sale reconciles it. Pick the service with `resolveCheckoutService(staffId, sessionTypeId)`, which reads the local pricing map (see docs/API.md, "Pricing map"); stop and ask on any status other than `resolved`.
- **Cancel:** `cancelAppointments` (`clientId`, `appointmentIds`). It works only before check-out. A checked-out appointment is `Completed`, and the guard refuses it.

Before the write-committing live tier, a tester can run the read-only preflight in [`docs/beta-smoke.md`](beta-smoke.md): it proves credential resolution, staff-token attachment and representative read-only tools against the sandbox without writing a record. The live tier ([`tests/live/README.md`](../tests/live/README.md)) runs this lifecycle against the Mindbody sandbox. By default it covers booking, reschedule, appointment arrival, a comp-paid checkout, a contract purchase funded by account credit, and cancellation (which the checkout prevents: the appointment is re-noted as a LEFTOVER instead). One workflow is a deliberate no-op there: `addClientArrival`, because it consumes a paid visit. See the [No-op policy](../tests/live/README.md#no-op-policy). The tier has run against the sandbox with authentication; its last recorded result is in that file's Status section, and the field behaviour it asserts is still being verified.
