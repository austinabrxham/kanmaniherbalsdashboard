# Interakt Chatbot Toggle Dashboard

This is a small local web app for your staff to:

- search Interakt contacts by name or phone number
- turn the chatbot back on after a human handoff
- avoid exposing your Interakt API key in the browser

## Important Interakt constraint

Based on Interakt's public docs and live API testing:

- `Get Users API` can retrieve contacts
- `User Track API` can update a user's traits
- `userId` is treated as a unique identifier
- there is no documented API for deleting a user trait
- Interakt rejects API updates to a trait named `user_id`

Because of that, the safest setup is:

1. Create a custom Interakt trait such as `chatbot_status`
2. Use values like `active` and `inactive`
3. In your chatbot trigger / flow logic, stop the chatbot only when `chatbot_status = inactive`
4. When staff want to take over, switch the trait to `inactive`
5. When the conversation is done, switch it back to `active`

If your current flow depends on a trait called `user_id`, you should migrate that rule in Interakt to a normal custom trait such as `chatbot_status`, because the public API does not allow `user_id` to be updated safely.

## Setup

1. Copy `.env.example` to `.env`
2. Fill in your Interakt secret key:

```env
INTERAKT_API_KEY=your_interakt_secret_key
PORT=3000
DEFAULT_COUNTRY_CODE=+91
DEFAULT_TRAIT_NAME=chatbot_status
DEFAULT_ACTIVE_VALUE=active
DEFAULT_INACTIVE_VALUE=inactive
```

3. Start the app:

```powershell
node server.js
```

4. Open `http://localhost:3000`

## Staff workflow

1. Search the customer by phone number or name
2. If the customer was handed to staff, the chatbot will already be off
3. Click `Turn Chatbot On` when the chatbot should take over again

## How it works

- The browser calls the local Node server
- The Node server calls Interakt using your API key
- Search uses Interakt's `Get Users API`, then filters results locally
- Toggle uses Interakt's `User Track API` to update one trait on the contact

## Notes

- Search currently pages through Interakt contacts and filters locally because the public examples emphasize pagination and date filters rather than name / phone search.
- The dashboard stores the selected trait name and values in the browser's local storage for convenience.
- If your staff always use the same rule, set the defaults in `.env` and leave the dashboard settings alone.

## Recommended next improvement

If you want this to become fully automatic, the next step would be:

- use an Interakt incoming-message webhook
- detect a keyword like "human" or "agent"
- automatically set the contact's chatbot trait to inactive

That would remove even the manual dashboard step for the first handoff.
