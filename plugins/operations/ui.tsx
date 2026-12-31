import { defineView } from "@inf.codes/ui-runtime";
import { Jobs } from "./jobs";
import { Secrets } from "./secrets";

export default defineView((ui) => {
  const area = "settings.pages/v1";
  const jobs = ui.pages.register({ area, id: "jobs", render: Jobs });
  const secrets = ui.pages.register({
    area,
    id: "secrets",
    localOnly: true,
    render: Secrets,
  });
  ui.navigation.add(area, { id: "jobs", label: "Jobs", page: jobs, order: 20 });
  ui.navigation.add(area, {
    id: "secrets",
    label: "Secrets",
    page: secrets,
    order: 30,
  });
});
