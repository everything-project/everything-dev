import { API, App, Plugin, UI } from "everything-dev/descriptor";

export default App({
  name: "death-contract-static.test",
  account: "death-contract-static.test",
  title: "Death Contract Static Fixture",
  host: { path: "host" },
  ui: UI({ path: "ui" }),
  api: API({ path: "api" }),
  plugins: {
    fakea: Plugin("fakea").path("plugins/fake-a", {
      dev: { mode: "full" },
    }),
    fakeb: Plugin("fakeb").path("plugins/fake-b"),
  },
});
