const url = process.env.DATABASE_URL;
if (!url || !url.includes("latch_test")) {
  throw new Error(
    `Integration test must target latch_test; DATABASE_URL=${url ?? "<unset>"}`,
  );
}
