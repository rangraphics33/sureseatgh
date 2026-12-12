# Passenger boarding passes

The boarding pass uses a random 24-byte token (192 bits) generated in PostgreSQL when a booking becomes confirmed. The token is not a booking ID or personal detail. Authenticated passengers retrieve their own token through `get_my_transport_boarding_token`; the table does not grant authenticated users direct access to the token column.

Drivers verify tokens against the exact departure assigned to their account. Verification returns passenger and payment details without changing the journey. The driver confirms boarding separately; that RPC locks the departure and booking, checks the verified payment record and current state again, and writes the existing boarding event. Concurrent confirmations therefore cannot board the same booking twice. The event notification informs the passenger.

## Enable the feature

1. Review and apply `supabase/migrations/20261211090000_secure_transport_boarding_tokens.sql` to the intended Supabase project.
2. Deploy the frontend containing the passenger boarding pass and driver manifest changes.
3. Test the complete flow using a Paystack test payment, an assigned driver, and the driver's secure camera-enabled device.

The migration has not been applied to a hosted project from this workspace. The QR scanner uses the browser `BarcodeDetector` API and rear-facing camera when supported. HTTPS and camera permission are required; manual token entry remains available when the browser or user does not provide camera access.
