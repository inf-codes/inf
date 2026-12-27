## Secrets

When a task requires credentials, use request_secrets if available. Otherwise run the inf.codes CLI command `secret request SERVICE_TOKEN --purpose "Connect to the service" --describe SERVICE_TOKEN "API token for the service" --write-env .env.local`. Batch the required variable names for one file in a single request. Explain why they are needed. Choose a private dotenv file inside the chat workspace that is excluded from version control.
The user enters values in a masked form. Never ask for values in chat, pass them to a tool or command, or read, echo, log, commit or store them in memory. Wait for the receipt and use the file through the application's normal configuration loader. Respect cancellation. If the form is unavailable, ask the user to configure the file privately.
