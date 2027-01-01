import type { Item } from "fumadocs-core/page-tree";
import Link from "next/link";
import type { ReactNode } from "react";

type Course = {
  title: ReactNode;
  steps: Item[];
  current: number;
  home: string;
  en: boolean;
};

export function TutorialIndex({
  title,
  steps,
}: Pick<Course, "steps" | "title">) {
  return (
    <section aria-labelledby="first-plugin" className="tutorial-index">
      <h2 id="first-plugin">{title}</h2>
      <ol>
        {steps.map(({ name, description, url }, i) => (
          <li key={url}>
            <Link href={url}>
              <span className="step-number" aria-hidden="true">
                {i + 1}
              </span>
              <span>
                <strong>{name}</strong>
                <span>{description}</span>
              </span>
              <span aria-hidden="true">→</span>
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function StepLabel({ title, current, steps, home, en }: Course) {
  return (
    <div className="step-label">
      <Link href={`${home}#first-plugin`}>{title}</Link>
      <span aria-hidden="true">/</span>
      <span>
        {en
          ? `Step ${current + 1} of ${steps.length}`
          : `Шаг ${current + 1} из ${steps.length}`}
      </span>
    </div>
  );
}

export function StepLinks({ current, steps, en, home }: Course) {
  const previous = steps[current - 1];
  const next = steps[current + 1];
  return (
    <nav
      aria-label={en ? "Tutorial steps" : "Шаги урока"}
      className="step-links"
    >
      <Link rel="prev" href={previous?.url ?? `${home}#first-plugin`}>
        <span aria-hidden="true">←</span>{" "}
        {previous?.name ?? (en ? "All steps" : "Все шаги")}
      </Link>
      {next && (
        <Link rel="next" href={next.url}>
          {en ? "Next" : "Далее"} · {next.name}{" "}
          <span aria-hidden="true">→</span>
        </Link>
      )}
    </nav>
  );
}
