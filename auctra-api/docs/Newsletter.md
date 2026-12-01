Auctra Newsletter

> **Product spec.** Shipped behaviour differs in places — see `architecture_guide.md` §4.6 and §11: zero-match emails still send, frequency is configurable, email verification is link-based (no OTP endpoints), unsubscribe links use a token version (no stored token), and re-subscribing reactivates the old subscription. The email worker sends the selection stored by the processing job.

Start-to-end map, including how a published property reaches this worker: [END_TO_END_FLOW.md](./END_TO_END_FLOW.md).

1. Overview
The Auctra Newsletter allows public users to receive periodic emails containing published properties that match their interests.
The newsletter uses the same search filters available in Auctra's public property search.
A user can have multiple property interests, but all active interests are combined into one newsletter.
Example:
User: Rahul

Interest 1:
Apartment / Bangalore / ₹50L–₹80L

Interest 2:
Farmland / Bangalore / ₹20L–₹40L

Interest 3:
Commercial / Mumbai / ₹1Cr–₹2Cr

Newsletter Frequency:
Weekly (Default, this is not configurable for now from user side)

Rahul receives one consolidated newsletter containing properties matching his active interests.

2. Complete High-Level Flow
Public User
    ↓
Create Account
    ↓
Verify Email using OTP
    ↓
Email Verified
    ↓
Open Newsletter Page
    ↓
Add Property Search Criteria
    ↓
Add More Criteria if Required
    ↓
Give Marketing Consent
    ↓ 
Subscribe
    ↓
Newsletter Subscription = ACTIVE
    ↓
Calculate next_run_at
    ↓
Wait Until Newsletter Is Due
    ↓
Scheduler Finds Due Subscription
    ↓
Claim Subscription
    ↓
Newsletter Processing Queue
    ↓
Newsletter Processing Worker
    ↓
Load Enabled Criteria
    ↓
Find Matching PUBLISHED Properties
    ↓
Query PostgreSQL Read Replica
    ↓
Combine Results
    ↓
Remove Duplicate Properties
    ↓
Select Properties
    ↓
Generate Newsletter
    ↓
Create Email Job
    ↓
Email Queue
    ↓
Email Worker
    ↓
Check Current Subscription Status
    ↓
Send through Marketing Email Provider
    ↓
User Receives Newsletter
    ↓
Record Newsletter Delivery
    ↓
Update next_run_at  //update during the query
    ↓
Wait for Next Cycle


3. Step 1 — User Creates a Public Account
Newsletter is a public-user feature, so the user needs a public account.
The user creates an account using their email address.
Example:
Name: Rahul
Email: rahul@example.com
Password: ********

After account creation:
email_verified = false

The user should not be treated as a verified newsletter recipient yet.

4. Step 2 — Verify the User's Email in Subscription Page
We need to verify the email address before sending newsletters.
This prevents someone from registering another person's email address and causing unwanted emails to be sent.
The flow is:
Create Account
    ↓
email_verified = false
    ↓
Verify email at Newsletter Subscription Page
    ↓
Send 6-digit OTP
    ↓
User receives OTP
    ↓
User enters OTP
    ↓
Verify OTP
    ↓
email_verified = true

Conceptually, we can have two APIs:
POST /auth/send-email-verification-otp

POST /auth/verify-email-otp

The verification API checks:
User exists
+
Email is not already verified
+
OTP is correct
+
OTP is still valid

After successful verification:
email_verified = true

Only verified users should be eligible for newsletter processing.

5. Step 3 — User enters their interest filters
The user opens the Newsletter page from the public Auctra website.
The Newsletter page should use the same search filters already available in public property search.
Example:
City: Bangalore
Property Type: Apartment
Minimum Price: ₹50 Lakhs
Maximum Price: ₹80 Lakhs

The user can save this as one criterion.

6. Step 4 — User Adds Multiple Property Interests
The user can have multiple criteria under one newsletter.
For example:
Criterion 1
Apartment / Bangalore / ₹50L–₹80L

Criterion 2
Farmland / Bangalore / ₹20L–₹40L

Criterion 3
Commercial / Mumbai / ₹1Cr–₹2Cr

These are separate interests, but they belong to the same newsletter subscription.
So the structure is:
User
  ↓
Newsletter Subscription
  ├── Criterion 1
  ├── Criterion 2
  └── Criterion 3

The user should not receive a separate email for each criterion.

7. Step 5 — Newsletter Frequency
For now, all newsletters will be sent weekly for now.
The system will store:
interval_days = 7
timezone
next_run_at

The user does not need to select a frequency during subscription creation for v1.
The backend will use interval_days = 7 to calculate the next newsletter run.
The interval_days field keeps the backend flexible so that different frequencies can be added later without changing the scheduling model.


8. Step 6 — User Gives Marketing Consent
The user must explicitly agree to receive the newsletter.
We record:
consented_at

The subscription should only become active after the required consent has been recorded.

9. Step 7 — User Subscribes to the Newsletter
When the user clicks:
Subscribe Newsletter

the backend validates:
1. User exists
2. Email is verified
3. Criteria are valid
4. Frequency is valid
5. Marketing consent is present
6. Any configured subscription/criteria limits are respected

Then the system creates:
NewsletterSubscription

and one or more:
NewsletterCriteria


10. Newsletter Subscription Structure
The newsletter has two levels.
Subscription-level information
This is common to the entire newsletter:
user_id
interval_days
timezone
status
consented_at
Unsubscribe_token    //do we need this token? The only advantage is that the user can unsubscribe on mail itself without login.
next_run_at
created_at
updated_at

Criteria-level information
Each property interest is stored separately:
criteria_id
newsletter_subscription_id
filters
status
created_at
updated_at

Criterion status can be:
ENABLED
DISABLED


11. Step 8 — Initial Subscription Status
After successful creation:
NewsletterSubscription = ACTIVE

The system calculates next_run_at.
Example:
Today:
September 21

Frequency:
Every 7 days

next_run_at:
September 28

The newsletter now waits until it is due.

12. Step 9 — What ACTIVE Means
ACTIVE means:
The newsletter is enabled and should be processed when next_run_at is reached.
Example:
Subscription A
Status: ACTIVE
Next Run: September 28

Until September 28, the scheduler does nothing for this subscription.

13. Step 10 — User Can Manage the Newsletter
The user can manage the newsletter at any time.
There are two different levels of control.
Individual criteria
The user can:
Add criterion
Update criterion
Disable criterion
Enable criterion

Example:
Criterion 1 → ENABLED
Criterion 2 → DISABLED
Criterion 3 → ENABLED

Only enabled criteria are used during matching.
Entire newsletter
The user can:
Pause
Resume
Unsubscribe


14. Step 11 — Pause the Newsletter
Pause means:
Temporarily stop the entire newsletter without deleting the saved interests.
Flow:
ACTIVE
   ↓
PAUSED

When paused:
Criteria remain saved
Frequency remains saved
Timezone remains saved
Scheduler ignores the subscription
No new newsletter processing starts
No newsletter emails are sent

The user can later resume:
PAUSED
   ↓
ACTIVE

The existing newsletter configuration is retained.

15. Step 12 — Unsubscribe
Unsubscribe means:
The user no longer wants to receive this newsletter.
This can be done from:
Newsletter settings

or:
Unsubscribe link inside the email

Flow:
ACTIVE / PAUSED
        ↓
UNSUBSCRIBED

After unsubscribe:
Scheduler skips the subscription
No new processing starts
Queued newsletter emails are skipped
No future newsletter emails are sent

The subscription and criteria can remain stored for history.

16. Step 13 — Unsubscribe Token
Every newsletter subscription has an unsubscribe_token.
The token is an opaque random value used by the unsubscribe link.
Example:
Newsletter Email
      ↓
Unsubscribe
      ↓
https://auctra.com/newsletter/unsubscribe?token=XYZ123
      ↓
Auctra validates token
      ↓
Find subscription
      ↓
status = UNSUBSCRIBED

The user does not need to log in to unsubscribe.

17. Step 14 — Scheduler Checks for Due Newsletters
A scheduler runs periodically.
The scheduler checks:
status = ACTIVE
AND
email_verified = true
AND
next_run_at <= current_time   //(check 1 hour before the next_run_at time)
Example:
Subscription A → Due
Subscription B → Not due
Subscription C → Due

The scheduler selects a small batch of due subscriptions.
We do not want one huge job to process every user at the same time.

18. Step 15 — Scheduler Claims the Subscription
Before processing a due newsletter, the scheduler claims it.
The reason is to prevent two workers from processing the same subscription at the same time.
Without claiming:
Worker 1 → sees Subscription A
Worker 2 → sees Subscription A

Both could process it and potentially create duplicate newsletters.
With claiming:
Subscription A → Due
        ↓
Worker 1 claims A
        ↓
Worker 2 skips A

The claim can be implemented using PostgreSQL locking such as:
FOR UPDATE SKIP LOCKED/Atomic locking

or another equivalent claim mechanism.
The important rule is:
One scheduled newsletter cycle should only be processed by one worker.

19. Step 16 — Queue 1: Newsletter Processing
Once the subscription is claimed, the scheduler puts a job into the newsletter-processing queue.
Example:
{
  "newsletterSubscriptionId": "123"
}

The scheduler does not perform the property search itself.
Its responsibility ends after creating the processing job.

20. Step 17 — Newsletter Processing Worker
The Newsletter Processing Worker receives the queued subscription.
It performs:
Load subscription
    ↓
Load enabled criteria
    ↓
Find matching properties
    ↓
Combine results
    ↓
Remove duplicates
    ↓
Select properties
    ↓
Generate newsletter
    ↓
Create newsletter run
    ↓
Create email job


21. Step 18 — Load Enabled Criteria
The worker loads only:
criteria.status = ENABLED

Example:
Criterion 1 → ENABLED
Criterion 2 → DISABLED
Criterion 3 → ENABLED

Only Criteria 1 and 3 participate in the property search.

22. Step 19 — Find Matching Published Properties
The worker takes the saved filters and finds properties that:
Match at least one active criterion
+
Are PUBLISHED

Only properties that are publicly available should be included.
Do not include properties that are still:
INGESTION
DRAFT
PENDING APPROVAL
REJECTED


23. Step 20 — Query the Read Replica
The live Auctra website uses Elasticsearch for customer search.
We should not make the newsletter perform a separate Elasticsearch query for every subscriber because, at large scale, this could put unnecessary load on the live search system.
Instead:
Main Application
        ↓
PostgreSQL Primary

Newsletter Processing
        ↓
PostgreSQL Read Replica

The read replica is used for newsletter matching.
This keeps newsletter read traffic separate from the main application workload.
A small amount of replica lag is acceptable.
Therefore, a property published a few seconds ago may appear in the next newsletter cycle rather than the current cycle.

24. Step 21 — Combine Results from Multiple Criteria
Suppose Rahul has three enabled criteria:
Criterion 1 → 8 matches
Criterion 2 → 12 matches
Criterion 3 → 5 matches

The worker combines the results.
If the same property matches multiple criteria, it should appear only once.
Example:
Criterion 1 ----\
Criterion 2 -----→ Unique Properties
Criterion 3 ----/

The newsletter contains unique properties across all enabled criteria.

25. Step 22 — Select the Most Relevant Properties
The newsletter should prioritize relevance to the user's saved search criteria.
The objective is to show the customer the properties that are most closely aligned with what they originally searched for.
Example
User's search:
City: Bangalore
Property Type: Flat
Budget: ₹50 Lakhs – ₹80 Lakhs

Suppose the search returns 25 matching properties.
The system should:
25 matching properties
        ↓
Calculate / determine relevance to user search
        ↓
Rank properties by relevance
        ↓
Select top 5 most relevant properties

The newsletter should therefore show:
1. Most relevant property
2. Second most relevant property
3. Third most relevant property
4. Fourth most relevant property
5. Fifth most relevant property

The exact relevance-ranking mechanism should be defined separately, but it should consider how closely each property matches the user's saved search criteria.
Possible relevance factors may include:
Exact city/location match
Exact property type match
Budget match
Locality match
Other filters selected by the user

26. Step 23 — Fill the Newsletter When Fewer Than 5 Relevant Properties Exist
The newsletter should aim to show up to 5 useful properties, but it should never add irrelevant properties just to reach five.
The selection should follow a fallback hierarchy.
Case 1 — Five or more matching properties
If the system finds 5 or more relevant properties:
Matching properties >= 5
        ↓
Rank by search relevance
        ↓
Select top 5

Example:
25 matching properties
        ↓
Top 5 most relevant
        ↓
Newsletter


Case 2 — Fewer than 5 matching properties
Suppose only 3 properties exactly match the user's search.
Exact matches = 3

The system should first include those 3 properties:
3 exact matching properties
        ↓
Add to newsletter

The remaining 2 positions should then be filled using the next fallback level.
3 exact matches
        +
2 fallback properties
        ↓
Up to 5 properties

The fallback properties should still be as relevant as possible to the customer's original search.

27. Step 24 — Fallback Search for Closest Relevant Properties
If the system cannot find enough exact matches, it should try to find nearby or closely related properties by relaxing the search criteria in a controlled way.
The purpose of the fallback is:
If Auctra cannot find exactly what the customer requested, show the closest useful alternatives rather than showing completely unrelated properties.
Example
Customer searched:
City: Bangalore
Property Type: Flat
Budget: ₹50L – ₹80L

Auctra finds only:
2 exact matches

The system can then try a fallback search such as:
Same property type
+
Nearby location
+
Slightly relaxed budget

For example:
Bangalore
Flat
₹45L – ₹85L

or:
Nearby city / locality
Flat
₹50L – ₹80L

The fallback should be progressively relaxed while keeping the result as close as possible to the customer's original intent.
Example hierarchy
Exact search
    ↓
Same property type + nearby location
    ↓
Same property type + slightly relaxed budget
    ↓
Nearby location + slightly relaxed budget
    ↓
Other approved fallback criteria

The exact fallback rules should be explicitly defined and should not arbitrarily change all search filters at once.

28. Step 25 — Handle Zero Exact Matches
If no properties match the user's search criteria:
Exact Matches = 0

the system should not immediately send a newsletter containing unrelated properties.
Instead, it should first try the fallback-search mechanism.
Exact matches = 0
        ↓
Try closest / nearest search
        ↓
Are relevant fallback properties available?

Case A — Fallback properties found
If the fallback search finds suitable alternatives:
0 exact matches
        ↓
Fallback search
        ↓
Relevant nearby properties found
        ↓
Rank by relevance
        ↓
Select up to 5
        ↓
Send newsletter

The newsletter should make it clear that these are alternative or nearby matches rather than exact matches.
For example:
We couldn't find exact matches for your search, but here are some similar properties you may be interested in.

Case B — No exact or suitable fallback properties
If Auctra cannot find either:
Exact matches

or:
Relevant fallback matches

then the final fallback is featured properties.
These properties should be explicitly marked as eligible for newsletter fallback, for example:
is_featured = true

The system can then select eligible featured properties and use them to populate the newsletter.
0 exact matches
        ↓
No suitable fallback matches
        ↓
Find eligible featured properties
        ↓
Select up to 5
        ↓
Send newsletter

The featured properties should still be deduplicated and should not be shown twice in the same newsletter.

29. Final Property Selection Hierarchy
The complete decision flow is therefore:
User's Saved Search
        ↓
Find Exact Matches
        ↓
┌────────────────────────────────┐
│ Are there 5 or more matches?   │
└───────────────┬────────────────┘
                │
          YES   │   NO
          ↓     │    ↓
      Rank by   │  Use all exact matches
      relevance │    ↓
          ↓     │  Need more properties?
      Select 5  │    ↓
                │  Yes
                │    ↓
                │ Try closest fallback search
                │    ↓
                │ Relevant fallback found?
                │    │
                │    ├── YES
                │    │     ↓
                │    │ Rank by relevance
                │    │     ↓
                │    │ Fill remaining slots
                │    │
                │    └── NO
                │          ↓
                │     Use eligible featured
                │     properties
                │
                ↓
         Final Newsletter
         Up to 5 properties


30. Property Selection Rules
The final selection logic should follow these principles:
Rule 1 — Relevance comes first
The primary objective is to show properties that best match the customer's saved search.
Rule 2 — Exact matches are always preferred
A property that exactly matches the user's search should be preferred over a fallback property.
Rule 3 — Never use fallback properties when enough exact matches exist
If 5 exact matches are available:
5 exact matches
+
0 fallback

Rule 4 — Use fallback only to fill missing slots
If there are 3 exact matches:
3 exact
+
2 fallback
=
5 total

provided suitable fallback properties exist.
Rule 5 — Do not force the count to five with irrelevant properties
If only 2 useful properties can be found after all fallback attempts:
2 useful properties

is better than sending 5 unrelated properties.
Rule 6 — Featured properties are the final fallback
Featured properties should only be used when exact and suitable fallback searches cannot provide enough useful properties.
Rule 7 — Never show the same property twice
If a property appears in both the exact and fallback result sets, it should only appear once.

31. Why Property Selection Is a Separate Decision
Property selection should remain a separate component of the newsletter system because the business definition of "relevant" can evolve.
Today:
Relevance to user's search

may be the primary objective.
Later, Auctra may also consider:
Search relevance
+
Property freshness
+
Auction urgency
+
Featured status
+
Property quality
+
Previously sent properties

The selection engine should therefore be designed independently from:
Subscription
Scheduler
NewsletterRun
Email processing

so the ranking strategy can be improved later without rebuilding the rest of the newsletter system.
The key V1 principle is:
Show the customer the most relevant properties first. Use progressively closer alternatives only when exact results are insufficient


32. Step 25 — Prevent Repeated Properties
Before selecting properties for the newsletter, the system checks the properties that were previously sent to the user.
If a property was already sent and there has been no meaningful update, it should not be selected again.
Example:
First Newsletter:
P1
P2
P3
P4
P5

Next Newsletter search returns:
P1
P2
P3
P4
P5
P6
P7

The system checks the previous newsletter delivery history.
Previously sent:
P1
P2
P3
P4
P5

New properties:
P6
P7

The system should prioritize the new properties and should not repeatedly send P1–P5 if there has been no meaningful change.
If a previously sent property has a meaningful customer-visible update, it may become eligible again.
If no new or meaningfully updated properties are available:
Matching Properties
        ↓
Previously Sent Properties
        ↓
No New Properties
        ↓
NewsletterRun = COMPLETED
        ↓
Update next_run_at
        ↓
Do not send email

This prevents the customer from receiving the same properties repeatedly in every newsletter cycle.



32. Step 26 — Generate Newsletter Content
Once the final properties are selected, the processor creates the newsletter content.
Example:
Bangalore Property Newsletter

1. Residential Plot
   ₹75 Lakhs
   Bangalore
   View Property →

2. Apartment
   ₹78 Lakhs
   Bangalore
   View Property →

3. Commercial Property
   ₹1.2 Crore
   Mumbai
   View Property →

Each property contains:
Title
Price
Location
Public property detail link

There is no lead-capture CTA.

30. Step 27 — Create NewsletterRun
Every scheduled newsletter cycle should have a NewsletterRun.
A run represents:
One attempt to process one newsletter subscription for one scheduled period.
It stores:
subscription_id
period_start
started_at
completed_at
status
matched_count
selected_count
error
Statuses:
PROCESSING
The newsletter is currently being processed.
COMPLETED
The cycle finished successfully.
This includes:
matched_count > 0

and also:
matched_count = 0

because zero results is a valid business outcome.
FAILED
The processing could not complete successfully.
Temporary technical failures can be retried.

31. Step 28 — Create Email Job
If properties were selected, create an email job.
Newsletter Processing Worker
        ↓
Create Email Job
        ↓
Queue 2

Example:
{
  "newsletterRunId": "456",
  "recipient": "rahul@example.com"
}

The email job can also store:
newsletter_run_id
recipient
payload
status
attempt_count
created_at
updated_at


32. Step 29 — Queue 2: Email Sending
The second queue is only for email sending.
Queue 2
    ↓
Email Worker
    ↓
Marketing Email Provider

This keeps newsletter processing separate from email delivery.
This also means we can scale the newsletter processing workers and email workers independently.

33. Step 30 — Email Worker Receives the Job
The email job starts as:
QUEUED

The worker picks it up:
QUEUED
   ↓
PROCESSING

Before sending the email, the worker checks the current newsletter subscription status.
This is important because the user might have paused or unsubscribed after the email was queued.

34. Step 31 — Check Current Subscription Status
ACTIVE
ACTIVE
  ↓
Send Email

PAUSED
PAUSED
  ↓
Do Not Send
  ↓
Email Job = SKIPPED

UNSUBSCRIBED
UNSUBSCRIBED
  ↓
Do Not Send
  ↓
Email Job = SKIPPED

This second status check prevents an unwanted email from being sent after the user has changed their preferences.

35. Step 32 — Send Marketing Email
Newsletter is a marketing email.
The email flow is:
Email Worker
      ↓
MarketingEmailService
      ↓
SendGrid / Mailchimp //which service to take?
      ↓
User Inbox

Transactional emails remain separate:
Transactional Emails
        ↓
SES

and:
Newsletter / Marketing Emails
        ↓
Marketing Email Provider

Before implementing the email integration, we should confirm:
Marketing Provider
Sending Domain
Transactional / Marketing separation


36. Step 33 — Record Newsletter Delivery
When the marketing provider accepts the email, create a NewsletterDelivery.
Example:
subscription_id
newsletter_run_id
property_id
sent_at
status
provider_message_id

This tells us exactly which properties were sent to the customer. 
Example:
User: Rahul

Newsletter Run: 456

Properties:
101
105
120
125
130


37. Step 34 — Prevent Duplicate Sends
The same newsletter cycle must not be sent twice if:
Worker crashes
Queue retries
Scheduler retries
Network timeout occurs
Multiple workers are active

Use a unique cycle identifier such as:
(subscription_id, period_start)

This identifies one newsletter cycle for one subscription.
The database and workers should use idempotent processing.
The queue alone should not be responsible for duplicate prevention.

38. Step 35 — Update next_run_at
After the current newsletter cycle is durably recorded, calculate the next run.
Example:
Current Run:
September 28

Interval:
7 days

Next Run:
October 5

Then:
status = ACTIVE
next_run_at = October 5

The newsletter waits until the next scheduled cycle.

39. Step 36 — Recurring Newsletter Cycle
The same process repeats:
ACTIVE
   ↓
next_run_at reached
   ↓
Scheduler
   ↓
Claim Subscription
   ↓
Queue 1
   ↓
Newsletter Processor
   ↓
Find Matching Properties
   ↓
Select Properties
   ↓
Generate Newsletter
   ↓
Create Email Job
   ↓
Queue 2
   ↓
Email Worker
   ↓
Check Subscription
   ↓
Send / Skip
   ↓
Record Result
   ↓
Update next_run_at
   ↓
Wait for Next Cycle

This continues until the user pauses or unsubscribes.

40. Step 37 — Pause Flow
When the user pauses:
ACTIVE
   ↓
PAUSED

The criteria remain saved.
The schedule remains saved.
The scheduler simply ignores the subscription.
If an email is already queued, the email worker checks the latest state and skips it.

41. Step 38 — Resume Flow
When the user resumes:
PAUSED
   ↓
ACTIVE

The subscription becomes eligible for processing again.
The exact behavior of next_run_at after a long pause should be confirmed before implementation.

42. Step 39 — Unsubscribe Flow
The customer can unsubscribe from the Auctra settings page or from the email itself.
User clicks Unsubscribe
        ↓
Validate unsubscribe token
        ↓
Subscription = UNSUBSCRIBED
        ↓
Scheduler skips it
        ↓
Newsletter processing does not start
        ↓
Email worker skips queued jobs

No further newsletters are sent.

43. Failure and Retry Handling
Failures can happen at different stages.
Newsletter processing failure
Examples:
Database temporary failure
Read replica unavailable
Processing failure

The newsletter run can become:
FAILED

and can be retried according to the retry policy.
Email sending failure
Examples:
Provider timeout
Network failure
Temporary provider error

The email job can be retried.
Retries must remain idempotent so that a retry does not create a duplicate send.


44. Read Replica Failure
If the PostgreSQL read replica is unavailable:
Newsletter Processing
        ↓
Replica unavailable
        ↓
Do not affect main application
        ↓
Retry / defer newsletter cycle

The main Auctra website should continue to work normally.

45. Future Optimization for Large Scale
The reviewer also discussed what happens if we eventually have a very large number of users.
Example:
100,000 users

Many users may have similar criteria.
For example:
User A → Bangalore
User B → Bangalore
User C → Bangalore
User D → Bangalore

Instead of running the same query separately for every user, we could later group similar criteria and reuse or pre-compute results.
Conceptually:
Similar Criteria
      ↓
One Shared Search
      ↓
Reuse Results
      ↓
Create User-Specific Newsletters

This is a future optimization.
We should first build the core system, measure the actual workload, and then optimize where necessary.

46. Status Summary
Newsletter Subscription
ACTIVE
→ Newsletter is enabled and will be processed when due.

PAUSED
→ Newsletter is temporarily stopped.
  Criteria and schedule remain saved.

UNSUBSCRIBED
→ User no longer wants the newsletter.
  No future newsletters are processed or sent.

Newsletter Criteria
ENABLED
→ Criterion participates in property matching.

DISABLED
→ Criterion remains saved but is ignored during matching.

Newsletter Run
PROCESSING
→ Current newsletter cycle is being processed.

COMPLETED
→ Newsletter cycle finished successfully.
  This includes zero matching properties.

FAILED
→ Newsletter cycle failed and may be retried.

Email Job
QUEUED
→ Waiting for the email worker.

PROCESSING
→ Email worker is attempting to send.

SENT
→ Email was accepted by the marketing provider.

FAILED
→ Sending failed and can be retried.

SKIPPED
→ Email was not sent because the subscription was paused/unsubscribed.


47. Final Architecture
                        PUBLIC USER
                              |
                              ↓
                       Create Account
                              |
                              ↓
                    Email Verification OTP
                              |
                              ↓
                    Email Verified = TRUE
                              |
                              ↓
                  Open Newsletter Page
                              |
                              ↓
                  Add Property Criteria
                              |
                    +---------+---------+
                    |         |         |
                    ↓         ↓         ↓
               Criterion   Criterion  Criterion
                    1         2         3
                    |         |         |
                    +---------+---------+
                              |
                              ↓
                 Select One Frequency
                              |
                              ↓
                     Marketing Consent
                              |
                              ↓
                         Subscribe
                              |
                              ↓
                  Newsletter = ACTIVE
                              |
                              ↓
                    Calculate next_run_at
                              |
                              ↓
                            WAIT
                              |
                              ↓
                Scheduler Finds Due Users
                              |
                              ↓
                    Claim Subscription
                              |
                              ↓
                          Queue 1
                              |
                              ↓
              Newsletter Processing Worker
                              |
                              ↓
                  Load Enabled Criteria
                              |
                              ↓
            PostgreSQL Read Replica Query
                              |
                              ↓
                Published Matching Properties
                              |
                              ↓
                Combine + Remove Duplicates
                              |
                              ↓
                   Select Final Properties
                              |
                              ↓
                    Generate Newsletter
                              |
                              ↓
                     NewsletterRun
                              |
                              ↓
                       Email Job
                              |
                              ↓
                          Queue 2
                              |
                              ↓
                        Email Worker
                              |
                              ↓
                Check Subscription Status
                              |
                +-------------+-------------+
                |             |             |
                ↓             ↓             ↓
             PAUSED     UNSUBSCRIBED      ACTIVE
                |             |             |
                ↓             ↓             ↓
              SKIP          SKIP        Send Email
                                              |
                                              ↓
                                  Marketing Email Provider
                                              |
                                              ↓
                                      User Receives Email
                                              |
                                              ↓
                                  NewsletterDelivery
                                              |
                                              ↓
                                      Update next_run_at
                                              |
                                              ↓
                                          NEXT CYCLE

50. Final End-to-End Summary
1. User creates a public account.
        ↓
2. User verifies email using OTP.
        ↓
3. User opens Newsletter page.
        ↓
4. User adds one or more property-search criteria.
        ↓
5. User chooses one newsletter frequency for all criteria.
        ↓
6. User gives marketing consent.
        ↓
7. Newsletter subscription is created as ACTIVE.
        ↓
8. next_run_at is calculated.
        ↓
9. Scheduler waits until the subscription is due.
        ↓
10. Scheduler claims the subscription.
        ↓
11. Processing job goes into Queue 1.
        ↓
12. Newsletter Worker loads ENABLED criteria.
        ↓
13. Worker finds matching PUBLISHED properties from PostgreSQL Read Replica.
        ↓
14. Results from all criteria are combined.
        ↓
15. Duplicate properties are removed.
        ↓
16. Property-selection logic chooses the final properties.
        ↓
17. Newsletter content is generated.
        ↓
18. NewsletterRun is recorded.
        ↓
19. Email job is created and placed in Queue 2.
        ↓
20. Email Worker picks up the job.
        ↓
21. Worker checks the latest subscription status.
        ↓
22. If PAUSED or UNSUBSCRIBED → skip email.
        ↓
23. If ACTIVE → send through Marketing Email Provider.
        ↓
24. NewsletterDelivery is recorded.
        ↓
25. next_run_at is updated.
        ↓
26. The process waits for the next cycle.

51. Open Questions
Before implementation is finalized, the following points should be confirmed.
User Account and Verification
What should be the OTP expiry time? -> 5-10 min
How many OTP resend attempts should be allowed? -3
How many incorrect OTP attempts should be allowed? -3

Newsletter Criteria
What is the maximum number of criteria a user can create? Max 3



Pause / Resume
When a user resumes after a long pause, should we:
Option A:
Continue from the original schedule

Option B:
Calculate a new next_run_at from the resume time



Email Provider
Which marketing provider are we choosing:
SendGrid
or
Mailchimp

What marketing sending domain/subdomain will be used?
Should the provider handle unsubscribe and List-Unsubscribe headers, or should Auctra manage the unsubscribe flow directly and only use the provider for delivery?

Future Scale
At what scale should we consider grouping similar criteria or pre-computing search results?
Do we want to measure query volume first before introducing this optimization?

Final Decision Flow
Before coding, the main things we need to lock down are:
Public User + Email Verification
        ↓
Newsletter Criteria
        ↓
One Common Frequency
        ↓
Property Matching Source
        ↓
Property Selection / Ranking
        ↓
Queue Technology
        ↓
Marketing Email Provider
        ↓
Pause / Resume / Unsubscribe Rules
        ↓
Duplicate Property Policy

Once these decisions are confirmed, the implementation can follow the end-to-end flow above without needing to redesign the core newsletter architecture.

