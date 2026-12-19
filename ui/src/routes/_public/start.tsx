import { CheckIcon, CopyIcon, RocketLaunchIcon } from "@phosphor-icons/react";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components";
import { PageContainer, PageHeader } from "@/components/app-components";
import { Textarea } from "@/components/ui/textarea";
import { startDeeplinks, startPrompt, TERMINAL_NOTE } from "@/lib/agent-handoff";
import { copyText } from "@/lib/clipboard";
import { pageTitle } from "@/lib/page-title";
import { useRuntimeOrigin } from "@/lib/use-runtime-origin";

export const Route = createFileRoute("/_public/start")({
  loader: async ({ context }) => {
    return { runtimeConfig: context.runtimeConfig };
  },
  head: ({ match }) => ({
    meta: [
      { title: pageTitle("Start with your agent", match.context.runtimeConfig) },
      {
        name: "description",
        content:
          "Say what you want to build, copy one prompt, and hand it to your agent: Claude, ChatGPT, Codex, Cursor, or Grok.",
      },
    ],
  }),
  component: StartPage,
});

function StartPage() {
  const { runtimeConfig } = Route.useLoaderData();
  const origin = useRuntimeOrigin(runtimeConfig);
  const [idea, setIdea] = useState("");
  const [copied, setCopied] = useState(false);

  const prompt = startPrompt(origin, idea);
  const deeplinks = startDeeplinks(prompt);

  const copy = async () => {
    const copied = await copyText(prompt);
    if (copied) {
      setCopied(true);
      toast.success("Copied. Paste it into your agent");
      setTimeout(() => setCopied(false), 2000);
    } else {
      toast.error("Couldn't copy. Select the text and copy it instead.");
    }
  };

  return (
    <PageContainer variant="default">
      <PageHeader
        headerTestId="start.heading"
        icon={RocketLaunchIcon}
        title="Start with your agent"
        description="Bring your own agent. Say what you want to build, and the prompt below hands it everything it needs."
      />

      <section className="flex max-w-2xl flex-col gap-6" data-testid="start.compose">
        <Textarea
          value={idea}
          onChange={(event) => setIdea(event.target.value)}
          placeholder="A recipe box, a habit tracker, a marketplace for hand-made guitars…"
          aria-label="What do you want to build?"
          data-testid="start.idea"
          rows={3}
        />

        <pre
          className="overflow-x-auto rounded-lg border border-border bg-card p-4 font-mono text-sm whitespace-pre-wrap text-foreground"
          data-testid="start.prompt"
        >
          {prompt}
        </pre>

        <Button data-testid="start.copy" onClick={() => void copy()} className="self-start">
          {copied ? <CheckIcon /> : <CopyIcon />}
          {copied ? "Copied. Paste it into your agent" : "Copy for your agent"}
        </Button>
      </section>

      <section className="flex max-w-2xl flex-col gap-3" data-testid="start.deeplinks">
        <h2 className="text-sm font-medium text-muted-foreground">
          Or open it straight in your agent
        </h2>
        <div className="flex flex-wrap gap-2">
          {deeplinks.map((link) => (
            <Button
              key={link.testId}
              variant="outline"
              size="sm"
              nativeButton={false}
              render={
                <a
                  href={link.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid={link.testId}
                >
                  {link.label}
                </a>
              }
            />
          ))}
        </div>
      </section>

      <p className="max-w-2xl text-sm text-muted-foreground" data-testid="start.skill-links">
        The prompt reads{" "}
        <a
          href={`${origin}/skill.md`}
          target="_blank"
          rel="noopener noreferrer"
          className="text-foreground underline underline-offset-2 hover:no-underline"
        >
          skill.md
        </a>
        {", "}
        the five-command front door (init, plugin add, dev, check, deploy). Your agent runs the
        loop; the platform stays out of it.
      </p>

      <p className="max-w-2xl text-xs text-muted-foreground" data-testid="start.terminal">
        {TERMINAL_NOTE}. Prompts guide you, <code className="font-mono">-y</code> skips them.
      </p>
    </PageContainer>
  );
}
