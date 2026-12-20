// Where the portal's backend lives. Both values are safe to publish: the publishable key only lets a browser ask,
// and row-level security decides what it gets. Never put the service role key or any Google key in this file.
// Locally, portal/dev/stack.mjs serves its own copy of this file with the local URL and key filled in.
window.PORTAL_CONFIG = {
  supabaseUrl: "https://cqfbiztzohiqszuoijen.supabase.co",
  anonKey: "sb_publishable_6wHe-svW4BPsTcj3-jsDbg_mnO6_zM-",   // the publishable key (new format); public by design
  billingUrl: "https://billing.stripe.com/p/login/5kQeVc6is08AazF0Pl7kc00",
  helpEmail: "hello@marketstories.ca",
};
