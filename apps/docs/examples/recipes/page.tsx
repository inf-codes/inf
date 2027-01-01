import { defineView, type PageProps } from "@inf.codes/ui-runtime";

const area = "settings.pages/v1";

function Preferences({ active }: PageProps) {
  return active ? (
    <section>
      <h2>Reading options</h2>
    </section>
  ) : null;
}

export default defineView((ui) => {
  const page = ui.pages.register({ area, id: "reading", render: Preferences });
  ui.navigation.add(area, {
    id: "open-reading",
    label: "Reading options",
    page,
    order: 20,
  });
});
