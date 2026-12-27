import { expect, mock, test } from "bun:test";
import { SelectField } from "@inf.codes/ui/components/select";
import { renderToStaticMarkup } from "react-dom/server";

test("the compact selector displays the localized label for an empty value", () => {
  const change = mock(() => {});
  const view = renderToStaticMarkup(
    <SelectField
      id="scope"
      aria-label="Устройства"
      size="sm"
      variant="ghost"
      value=""
      items={[
        {
          value: "",
          label: "Все устройства",
          lang: "ru",
          icon: <span aria-hidden="true">icon</span>,
        },
        { value: "other", label: "Other" },
      ]}
      onValueChange={change}
    />,
  );
  expect(view).toContain('role="combobox"');
  expect(view).toContain('aria-label="Устройства"');
  expect(view).toContain('id="scope"');
  expect(view).toContain('data-slot="select-trigger"');
  expect(view).toContain('data-slot="select-label"');
  expect(view).toContain('data-slot="select-icon"');
  expect(view).toContain('data-size="sm"');
  expect(view).toContain('data-variant="ghost"');
  expect(view).toContain('lang="ru"');
  expect(view).toContain("Все устройства");
  expect(view).toContain(">icon<");
  expect(view).not.toContain("<select");
  expect(change).not.toHaveBeenCalled();
});

test("an unavailable saved choice remains visible until the user explicitly changes it", () => {
  const change = mock(() => {});
  const render = (value: string | null) =>
    renderToStaticMarkup(
      <SelectField
        aria-label="Provider"
        disabled
        placeholder="Choose a provider"
        value={value}
        items={[
          { value: "old", label: "Unavailable <model>", disabled: true },
          { value: "new", label: "New model" },
        ]}
        onValueChange={change}
      />,
    );
  const disabled = render("old");
  expect(disabled).toContain("Unavailable &lt;model&gt;");
  expect(disabled).toContain("disabled");
  expect(render(null)).toContain("Choose a provider");
  expect(render("missing")).toContain("Choose a provider");
  expect(change).not.toHaveBeenCalled();
});
