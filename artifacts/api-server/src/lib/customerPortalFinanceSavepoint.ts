// This helper requires a caller-owned PostgreSQL transaction. No pool or
// credentials are imported. Any rollback failure propagates to the owner.
type SavepointClient = { query(statement: string): Promise<unknown> };
export async function withCustomerPortalFinanceSavepoint<T>(
  client: SavepointClient, work: () => Promise<T>,
): Promise<T> {
  await client.query("SAVEPOINT customer_portal_finance_row");
  try {
    const result = await work();
    await client.query("RELEASE SAVEPOINT customer_portal_finance_row");
    return result;
  } catch (error) {
    await client.query("ROLLBACK TO SAVEPOINT customer_portal_finance_row");
    await client.query("RELEASE SAVEPOINT customer_portal_finance_row");
    throw error;
  }
}
