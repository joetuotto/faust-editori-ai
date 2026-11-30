/**
 * src/components/AssistantPanel.js - Liminal Engine, FAUST's one assistant (long-manuscript stage P9).
 *
 *   AssistantPanel(props)
 *     open              the panel is shown (the right column's slot); closed, it keeps its conversation
 *     onClose()         the head's ×
 *     project, chapter  the project and the open chapter
 *     text              the open chapter's live text
 *     editorRef         the manuscript facade (value, selectionStart, selectionEnd, focus)
 *     selection         { text, start, end } | null: the manuscript's selection as the app knows it
 *     epoch             the project epoch: a question's selection belongs to the project it was asked in
 *     view              'editor' | 'cards' | 'none': what the page shows now (an answer goes into a chapter only
 *                       while its text is on screen)
 *     asking, onAsking(on)           Kysyvä tila of the project (stored in the project)
 *     aiConfig, onOpenAISettings     the model line
 *     held              null | string: why a question waits (another AI command runs; chapterReview.js waitReason)
 *     onBusy(on)        a question is on its way: the other AI commands wait for it
 *     input, onInput(text)           the question field (the app's, so that dictation can fill it)
 *     voice             null | { state, label, title, disabled, onToggle }: dictation into the field (the shared
 *                       VoiceInput of the app)
 *     draftWaits        a Tekoälyn luonnos waits in the open chapter
 *     onInsertDraft(options), onSuggest(options)   the answer into the text through the suggestion layer
 *                       (quickEdit.js insertDraft, suggestText); they answer { ok, code?, message? }
 *
 * The answer streams in through the request layer (aiClient, role `analysis` for talk, `prose` when the author asks
 * for text to insert: read from the question's words, and shown under the field as a choice the author can change for
 * the question being typed, ruling D-1); the request carries the earlier turns (assistantSession.js historyForRequest,
 * with the previous turn quoted next to a question that leans on it) and the context of the `assistant` task profile,
 * which the row Mitä malli näkee shows as for any other request. No control of the
 * panel writes text: Lisää luonnoksena makes one pending draft at the caret, Ehdota valintaan suggestions over the
 * selection the question was about, Kopioi copies. The conversation lives for the session only; Tyhjennä clears it,
 * and another project starts a new one (app.js remounts the panel with the project epoch).
 *
 * Long-manuscript stage P10: when the setting `Saa lukea käsikirjoitusta työkaluilla` of the role's model is on, the
 * tools go with every question, talk and a request for text alike, and it is answered in rounds (askWithTools, over
 * src/services/ai/assistantTools.js runToolLoop and runTool). Talk reads the whole book; a request for text reads only
 * its chapter and the ones before it, and one that quotes a passage of the open chapter to change it asks for
 * ehdota_muutos in its first round (fix round 2, A-05); neither proposes in Kysyvä tila nor in a chapter marked Ei
 * tekoälylle. The answer shows what it read and could not read, the row says the tools are on, and Näytä kehote shows
 * their definitions and what each round of the last question read. Off, nothing changes.
 *
 * The rules are in src/services/ai/assistantSession.js, which Jest tests; this file draws them and does the asking
 * (startQuestion, chapterTextNow, prepareRequest decide what is sent: fix round 1 of the stage, C-06). Classes of
 * styles/faust-components.css; style objects hold layout only.
 *
 * Bundled with app.js by webpack. Uses the global React like the rest of the app.
 */
import { icons } from './icons.js';
import { Callout, EmptyState, IconButton, VoiceButton, notify } from './ui.js';
import { shortcut } from './Dialogs.js';
import { AiModelBadge } from './AiModelSettings.js';
import { ContextRow, useContextPreview } from './ContextRow.js';
import { getAIClient } from '../services/ai/aiClient.js';
import { getContextSession } from '../services/ai/contextSession.js';
import { chaptersInOrder, isChapterBlocked } from '../services/ai/contextBuilder.js';
import { chapterNumbers, hasNestedChapters } from '../services/project/chapterTimes.js';
import { folderCases } from '../services/story/codex.js';
import { failureReason } from '../services/ai/failureNotice.js';
import { lemmasReady, getLemmaCache } from '../services/language/lemmaCache.js';
import { relocateTarget } from '../editor/suggestionModel.js';
import { modelLabel } from '../services/format.fi.js';
import {
  ASSISTANT, ASSISTANT_TEXT, appendTurn, updateTurn, historyForRequest, historyBudget, chosenRole, choiceAfter, questionReading,
  questionNames, openChapterLabel, assistantTask, assistantRequest, answerFromResult, answerActions, plainAnswer, draftOf,
  createPairGuard, startQuestion, chapterTextNow, prepareRequest
} from '../services/ai/assistantSession.js';
import {
  TOOLS_TEXT, toolDefinitions, definitionsText, toolsSettingOn, toolsFor, loopRoom, toolReserve, toolRules, toolTextRule,
  guardFor, quotedChange, runTool, runToolLoop, roundsText, answerFromLoop, loopOutcome
} from '../services/ai/assistantTools.js';

const { createElement: e, useState, useEffect, useMemo, useRef } = React;

const NONE = [];
// Unreachable today (the final review, S2-08; kept as a guard by the lead's ruling): app.js always passes an open
// chapter. The last chapter cannot be deleted, deleting the open one opens a neighbour, an empty structure opens with
// `Luku 1`, a text-less folder opens as a chapter, and the views (Aikajana, Hahmot, Paikat, …) leave the editor's
// chapter in place. It guards a question from being sent, and its answer placed, with no chapter to belong to.
const NO_CHAPTER = 'Avaa ensin luku.';
// The two readings of a question under the field (ruling D-1 of stage P9), drawn as the outline bar's place choice is
const CHOICES = [
  { value: 'analysis', label: ASSISTANT_TEXT.choiceTalk, title: ASSISTANT_TEXT.choiceTalkTip },
  { value: 'prose', label: ASSISTANT_TEXT.choiceText, title: ASSISTANT_TEXT.choiceTextTip }
];
// A press on the choice keeps the focus in the question field, so Enter still sends
const keepFocus = (ev) => ev.preventDefault();

/**
 * The tools of a question (long-manuscript stage P10): off unless the setting `Saa lukea käsikirjoitusta työkaluilla` of
 * the role's model is on (assistantTools.js toolsFor). A request for text reads only the chapter it is asked in and the
 * ones before it (upTo), and proposes a change only when it is not about a selection (fix round 1, C-01 and A-05);
 * one that quotes a passage of the open chapter to change it asks for ehdota_muutos in its first round (`choice`; fix
 * round 2, A-05). `ask`: the question, the open chapter's text, the book's names and whether the chapter is marked Ei
 * tekoälylle (quotedChange; read only while the setting is on). In a chapter marked Ei tekoälylle ehdota_muutos does
 * not go (the P10 follow-up, review A-08). With them on: the definitions, the room their results may take, what the
 * context leaves for them, and the rule lines of the system text (in the place of the material rule, and of the text
 * rule of a request for text that may propose).
 */
function toolPlan(client, config, role, asking, answerTokens, project, chapterId, hasSelection, ask = null) {
  const model = client.modelFor(role);
  const allowed = toolsSettingOn(config || client.configSnapshot(), model);
  const blocked = !!(ask && ask.blocked === true);
  const change = allowed && role === 'prose' && !asking && !hasSelection && ask ? !!quotedChange(ask) : false;
  const mode = toolsFor({ allowed, role, asking, hasSelection, change, blocked });
  if (!mode.on) return { ...mode, definitions: null, room: 0, reserve: 0, rules: NONE, textRule: null, upTo: null };
  // A book with a chapter under another sends the chapter's number as text (2.1; ruling 4.1 of amendment A13)
  const definitions = toolDefinitions({ write: mode.write, nested: hasNestedChapters(project && project.structure) });
  const room = loopRoom(client.budgetFor(model, answerTokens));
  const upTo = mode.text ? chapterId : null;
  return {
    ...mode, definitions, room, reserve: toolReserve(room, definitions), upTo,
    rules: toolRules(project, { write: mode.write, upTo, blocked }), textRule: toolTextRule(mode)
  };
}

// A disabled button shows no tooltip of its own: the span around it carries the reason (menu spec B.8)
function ActionButton({ label, title, reason, onClick }) {
  return e('span', { title: reason || title, style: { display: 'inline-flex' } },
    e('button', {
      type: 'button',
      className: 'faust-btn faust-btn--sm',
      disabled: !!reason,
      onClick
    }, label));
}

export function AssistantPanel(props) {
  const {
    open, onClose, project, chapter, text = '', editorRef, selection, epoch, view = 'editor',
    asking = false, onAsking, aiConfig, onOpenAISettings, held = null, onBusy,
    input = '', onInput, voice = null, draftWaits = false, onInsertDraft, onSuggest
  } = props;

  const [turns, setTurns] = useState(NONE);
  const [busy, setBusy] = useState(null);
  const [copiedId, setCopiedId] = useState(null);
  // The rounds of the last question that went with the tools (stage P10): Näytä kehote shows what each one read
  const [lastRounds, setLastRounds] = useState(null);
  // The author's reading of the question being typed (null: the inference); it goes when the field is empty again
  const [choice, setChoice] = useState(null);
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const busyRef = useRef(null);
  const projectRef = useRef(project);
  projectRef.current = project;
  const chapterRef = useRef(chapter);
  chapterRef.current = chapter;
  const aliveRef = useRef(true);
  const bodyRef = useRef(null);
  const fieldRef = useRef(null);

  const chapterId = chapter ? chapter.id : null;
  const blocked = !!(chapter && chapter.noAI === true);
  const hasSelection = !!(selection && typeof selection.text === 'string' && selection.text.trim() !== '' && !blocked);
  // The book's names: a question that opens with one is not read as a verb (Anna is not antaa)
  const names = useMemo(() => questionNames(project), [project && project.codex, project && project.characters, project && project.structure]);
  // The role goes by the author's choice under the field when there is one, else by the question's words (D-1); the
  // model line, the row and the request follow it
  const kept = choiceAfter(choice, input);
  useEffect(() => {
    if (choice !== kept) setChoice(kept);
  }, [choice, kept]);
  const role = chosenRole({ question: input, asking, names, choice: kept });
  const reading = questionReading({ question: input, asking, names, choice: kept });
  const answerTokens = ASSISTANT.ANSWER_TOKENS[role];
  const chapters = useMemo(() => chaptersInOrder(project), [project && project.structure]);
  // The open chapter's number as the summaries give it (2.1 for a chapter under another)
  const numbered = useMemo(() => chapterNumbers(project && project.structure), [project && project.structure]);
  // Which earlier pairs no longer go because of a chapter marked "Ei tekoälylle" (kept across renders)
  const pairGuardRef = useRef(null);
  if (!pairGuardRef.current) pairGuardRef.current = createPairGuard();
  const leaveOutFor = pairGuardRef.current;

  // What the next question would carry of the conversation: the row and Näytä kehote show it, and the panel says
  // where the oldest turns were folded into the recap line and which pairs stay out
  const client = getAIClient();
  const history = historyForRequest(turns, historyBudget(client.budgetFor(client.modelFor(role), answerTokens)), {
    leaveOut: leaveOutFor(project),
    // A question that leans on the previous turn gets it quoted next to it; Näytä kehote shows it (the P9 follow-up)
    question: input,
    selection: hasSelection
  });
  // Liminal Engine's tools (stage P10): only when the model's own setting is on. Off, the question is built and sent as
  // before
  const tooling = toolPlan(client, aiConfig, role, asking, answerTokens, project, chapterId, hasSelection, { question: input, text, names, blocked });
  const task = assistantTask({
    question: input, asking, role, hasSelection, blocked,
    chapterLabel: openChapterLabel(numbered, chapterId), recap: history.recap, overheadChars: history.chars + tooling.reserve,
    toolRules: tooling.rules, toolTextRule: tooling.textRule
  });
  const editor = editorRef ? editorRef.current : null;
  const preview = useContextPreview({
    task,
    project,
    chapterId,
    text,
    cursor: editor && Number.isFinite(editor.selectionStart) ? editor.selectionStart : null,
    selection: hasSelection ? { from: selection.start, to: selection.end } : null,
    role,
    answerTokens,
    disabled: !open || !chapter
  });
  const sent = preview.built ? assistantRequest(preview.built, history) : null;
  // Mitä malli näkee and Näytä kehote say whether the tools go, show their definitions as they are sent, and after a
  // question with them what each round read (stage P10). Null with the setting off: the row is as it was
  const toolsView = tooling.note === null ? null : {
    note: tooling.note,
    tip: tooling.tip,
    label: TOOLS_TEXT.promptToolsLabel,
    hint: tooling.choice ? `${TOOLS_TEXT.promptToolsHint} ${TOOLS_TEXT.promptChoiceHint}` : TOOLS_TEXT.promptToolsHint,
    text: tooling.on ? definitionsText(tooling.definitions) : '',
    rounds: lastRounds && lastRounds.length > 0
      ? { label: TOOLS_TEXT.promptRoundsLabel, hint: TOOLS_TEXT.promptRoundsHint, text: roundsText(lastRounds) }
      : null
  };

  useEffect(() => {
    aliveRef.current = true;
    // Työkalut ▸ Tekoäly ▸ Pysäytä tekoäly stops the client's requests: a question still waiting for Voikko's base
    // forms has none yet, so it is stopped here too (P9 review C-07)
    const unlisten = getAIClient().onCancelAll(() => stop());
    return () => {
      unlisten();
      aliveRef.current = false;
      // Another project (the panel remounts): its question goes with it, and nothing waits for it any more. Its own
      // send says nothing more after this (C-11: a late onBusy(false) would free a question of the new project)
      const running = busyRef.current;
      if (running) {
        running.cancelled = true;
        if (running.wake) running.wake();
        if (running.halt) running.halt();
        if (running.handle) running.handle.cancel();
        if (onBusy) onBusy(false);
      }
    };
  }, []);

  // The newest turn is kept in view while it streams, unless the author has scrolled up to read; a new question
  // brings the end of the conversation back into view
  const last = turns.length > 0 ? turns[turns.length - 1] : null;
  const stickRef = useRef(true);
  const onBodyScroll = (ev) => {
    const body = ev.currentTarget;
    stickRef.current = body.scrollHeight - body.scrollTop - body.clientHeight < 48;
  };
  useEffect(() => {
    const body = bodyRef.current;
    if (body && stickRef.current) body.scrollTop = body.scrollHeight;
  }, [turns.length, last && last.text.length, last && last.status, open]);

  // The field takes the focus when the panel opens; not when the panel is mounted open (another project was opened:
  // the focus stays where the opening left it, P9 review C-11)
  const wasOpenRef = useRef(open);
  useEffect(() => {
    const was = wasOpenRef.current;
    wasOpenRef.current = open;
    if (open && !was && fieldRef.current && !busyRef.current) fieldRef.current.focus();
  }, [open]);

  const sendReason = !chapter ? NO_CHAPTER : held ? held : !input.trim() ? ASSISTANT_TEXT.needQuestion : null;

  async function send() {
    if (busyRef.current || held || !chapter) return;
    const start = startQuestion({ input, asking, names, choice: kept, chapterId, epoch, selection: hasSelection ? selection : null, blocked, now: Date.now() });
    if (!start) return;
    const { question, questionTurn, answerTurn } = start;
    const past = turnsRef.current;
    // wake: a stop while the base forms are awaited ends the wait at once; halt: the same for a tool of the question
    // (stage P10)
    const holder = { handle: null, cancelled: false, streamed: '', wake: null, halt: null };
    stickRef.current = true;
    busyRef.current = holder;
    setBusy(holder);
    setTurns(appendTurn(appendTurn(past, questionTurn), answerTurn));
    // The next question starts from the inference again (D-1)
    setChoice(null);
    // Näytä kehote's rounds are those of the question asked last: a new question clears them (P10 fix round 1, C-05)
    setLastRounds(null);
    if (onInput) onInput('');
    if (onBusy) onBusy(true);

    const finish = (fields) => {
      if (!aliveRef.current) return;
      setTurns(list => updateTurn(list, answerTurn.id, fields));
    };
    try {
      const textNow = () => chapterTextNow({
        project: projectRef.current,
        chapterId,
        openChapterId: chapterRef.current ? chapterRef.current.id : null,
        editorValue: editorRef && editorRef.current ? editorRef.current.value : undefined
      });
      // Voikko's base forms of the chapter as it is now and of the question's words: a moment at most (stage P6)
      const waiting = lemmasReady({ project: projectRef.current, chapterId, text: textNow(), words: [question] });
      if (waiting && !holder.cancelled) await Promise.race([waiting, new Promise((resolve) => { holder.wake = resolve; })]);
      holder.wake = null;
      if (holder.cancelled || !aliveRef.current) {
        finish(answerFromResult({ ok: true, cancelled: true, text: '' }));
        return;
      }

      const ai = getAIClient();
      const facade = chapterRef.current && chapterRef.current.id === chapterId && editorRef ? editorRef.current : null;
      const rowProps = preview.rowProps;
      // The tools as they are when the question goes (the setting may have changed while it was typed, the text too)
      const plan = toolPlan(ai, aiConfig, start.role, asking, start.tokens, projectRef.current, chapterId, !!start.target, {
        question, text: textNow(), names, blocked: isChapterBlocked(projectRef.current, chapterId)
      });
      const prepared = prepareRequest({
        start,
        asking,
        project: projectRef.current,
        chapterId,
        text: textNow(),
        cursor: facade && Number.isFinite(facade.selectionStart) ? facade.selectionStart : null,
        past,
        historyChars: historyBudget(ai.budgetFor(ai.modelFor(start.role), start.tokens)),
        build: (args) => getContextSession().build(args),
        exclude: rowProps ? rowProps.exclude : undefined,
        include: rowProps ? rowProps.include : [],
        leaveOut: leaveOutFor(projectRef.current),
        tools: plan.on ? { rules: plan.rules, textRule: plan.textRule, reserve: plan.reserve } : null
      });
      // A question asked while its chapter is marked "Ei tekoälylle" carried nothing of it: it may go on later
      if (prepared.bookOnly && aliveRef.current) setTurns(list => updateTurn(list, questionTurn.id, { bookOnly: true }));
      if (!prepared.ok) {
        finish({ status: 'error', error: prepared.error });
        return;
      }
      if (plan.on) {
        await askWithTools({ ai, start, question, prepared, plan, holder, answerTurn, finish });
        return;
      }
      const handle = ai.request({
        role: start.role,
        system: prepared.request.system,
        messages: prepared.request.messages,
        maxTokens: start.tokens,
        thinking: ASSISTANT.THINKING,
        onText: (_delta, full) => {
          holder.streamed = full;
          if (aliveRef.current) setTurns(list => updateTurn(list, answerTurn.id, { text: full }));
        },
        meta: { action: ASSISTANT.ACTION, actionLabel: ASSISTANT.ACTION_LABEL, instruction: question, chapterId }
      });
      holder.handle = handle;
      if (holder.cancelled) handle.cancel();
      const result = await handle.result;
      finish(answerFromResult(result, holder.streamed));
    } catch (error) {
      finish({ status: 'error', error: ASSISTANT_TEXT.failed(failureReason(error)) });
    } finally {
      // A panel that was unmounted meanwhile said its onBusy(false) then (C-11)
      if (busyRef.current === holder) busyRef.current = null;
      if (aliveRef.current) {
        setBusy(null);
        if (onBusy) onBusy(false);
      }
    }
  }

  // A question with the tools (stage P10): the rounds of assistantTools.js runToolLoop, each one request through aiClient
  // with the same role, budget and thinking as a question without them. The rounds share a runId, so the usage log has
  // one row for the question, and each request carries the labels of what the round before read (`Liminal Engine luki:
  // luku 7`); the row ends with the question's own outcome (fix round 1, A-03). The answer streams in round by round (a
  // request for text shows only the round being written: its answer is the round that answered, fix round 1, C-01); a
  // stop ends the loop at once, also between rounds and while a tool waits. A tool reads the project, the open chapter
  // and the editor as they are when it runs, never as the question found them.
  async function askWithTools({ ai, start, question, prepared, plan, holder, answerTurn, finish }) {
    const runId = `assistant-${answerTurn.id}-${Date.now().toString(36)}`;
    const lastOnly = plan.text === true;
    let before = '';
    const show = (fields) => { if (aliveRef.current) setTurns(list => updateTurn(list, answerTurn.id, fields)); };
    // A stop settles this at once: the loop does not wait for a tool that is still running (fix round 1, C-02)
    const halted = new Promise((resolve) => { holder.halt = resolve; });
    if (holder.cancelled) holder.halt();
    // The open chapter's text is the editor's; any other chapter's is the stored one (runTool falls back to it)
    const liveText = (item) => {
      const open = chapterRef.current;
      const editor = editorRef ? editorRef.current : null;
      return open && item && item.id === open.id && editor && typeof editor.value === 'string' ? editor.value : undefined;
    };
    const loop = await runToolLoop({
      system: prepared.request.system,
      messages: prepared.request.messages,
      tools: plan.definitions,
      room: plan.room,
      // A request for text that changes a quoted passage of the open chapter asks for ehdota_muutos first (A-05)
      firstChoice: plan.choice,
      isCancelled: () => holder.cancelled || !aliveRef.current,
      stopped: halted,
      send: (request, info) => {
        if (lastOnly) {
          holder.streamed = '';
          show({ text: '' });
        }
        const handle = ai.request({
          role: start.role,
          system: request.system,
          messages: request.messages,
          tools: request.tools,
          ...(request.toolChoice ? { toolChoice: request.toolChoice } : null),
          maxTokens: start.tokens,
          thinking: ASSISTANT.THINKING,
          onText: (_delta, full) => {
            holder.streamed = before && !lastOnly ? `${before}\n\n${full}` : full;
            show({ text: holder.streamed });
          },
          meta: { action: ASSISTANT.ACTION, actionLabel: ASSISTANT.ACTION_LABEL, instruction: question, chapterId, runId, reads: info.reads, tried: info.tried }
        });
        holder.handle = handle;
        if (holder.cancelled) handle.cancel();
        return handle.result;
      },
      run: (use, info) => runTool(use.name, use.input, {
        project: projectRef.current,
        openChapterId: chapterRef.current ? chapterRef.current.id : null,
        textOf: liveText,
        // The search by base form has its own switch, as in Etsi; a name in the ledger is matched as mentions are
        lemmaTable: () => getLemmaCache().table({ any: true }),
        mentionTable: () => getLemmaCache().table(),
        warmTerms: (terms) => getLemmaCache().warmTerms(terms),
        stopped: halted,
        guard: guardFor(projectRef.current),
        room: info.room,
        write: plan.write,
        upTo: plan.upTo,
        // ehdota_muutos goes the way of Ehdota valintaan: suggestions, logged against the request that asked for them
        suggest: (options) => (onSuggest ? onSuggest({ ...options, meta: info.result && info.result.logMeta ? info.result.logMeta : null }) : null)
      }),
      onRound: (state) => {
        before = state.text;
        holder.streamed = lastOnly ? state.last : state.text;
        show({ text: holder.streamed, reads: state.reads, tried: state.tried, suggested: state.suggested });
      }
    });
    holder.halt = null;
    if (aliveRef.current) {
      setLastRounds(loop.rounds);
      // The usage row tells how the question ended, not its worst request (a stop between rounds, Tekoäly pois before the
      // next request, the cap; and an answer after the server refused the first round's tool_choice is ok: verify round
      // 2, new problem 1); a question of another project writes nothing (the panel was remounted)
      ai.endRun({ runId, ...loopOutcome(loop) });
    }
    finish(answerFromLoop(loop, (result) => answerFromResult(result, holder.streamed), { lastOnly }));
  }

  function stop() {
    const running = busyRef.current;
    if (!running) return;
    running.cancelled = true;
    if (running.wake) running.wake();
    if (running.halt) running.halt();
    if (running.handle) running.handle.cancel();
  }

  function clear() {
    if (busyRef.current) return;
    setTurns(NONE);
    setCopiedId(null);
    setLastRounds(null);
  }

  // The answer into the text: never directly, always through the suggestion layer, and back to the manuscript
  function toText(result) {
    if (result && result.ok) {
      if (editorRef && editorRef.current && typeof editorRef.current.focus === 'function') editorRef.current.focus();
      return;
    }
    if (result && result.message) notify(result.code === 'no-changes' ? 'info' : 'warning', result.message);
  }
  // An answer that stopped short goes in up to its last whole sentence (quickEdit.js trims it and marks the block)
  const insertDraft = (answer, question) => toText(onInsertDraft ? onInsertDraft({
    chapterId, text: answer.text, stop: draftOf(answer).stop, direction: question ? question.text : '', meta: answer.logMeta
  }) : null);
  const suggest = (answer, question) => toText(onSuggest ? onSuggest({
    chapterId, target: question.target, text: answer.text, meta: answer.logMeta
  }) : null);
  async function copy(answer) {
    try {
      await navigator.clipboard.writeText(answer.text);
      setCopiedId(answer.id);
      setTimeout(() => { if (aliveRef.current) setCopiedId(id => (id === answer.id ? null : id)); }, 1500);
    } catch (error) {
      notify('error', ASSISTANT_TEXT.copyFailed(failureReason(error)));
    }
  }

  // --- Drawing ---

  const titleOf = (id) => {
    const found = chapters.find(item => item.id === id);
    return found ? String(found.title || '').trim() : '';
  };
  const here = {
    chapterId,
    epoch,
    view: chapter ? view : 'none',
    blocked,
    draftWaits,
    text: editor && typeof editor.value === 'string' ? editor.value : text,
    titleOf,
    relocate: relocateTarget
  };

  const speaker = (turn) => {
    const name = turn.model ? modelLabel(turn.model) : ASSISTANT_TEXT.speaker;
    return turn.status !== 'streaming' && Number.isFinite(turn.ms) ? `${name} · ${ASSISTANT_TEXT.seconds(turn.ms)}` : name;
  };

  // What the answer read with the tools, what it could not read and whether it proposed a change (stage P10): one muted
  // line each
  const readLines = (turn) => {
    const reads = Array.isArray(turn.reads) ? turn.reads : NONE;
    const tried = Array.isArray(turn.tried) ? turn.tried : NONE;
    const suggested = Number(turn.suggested) || 0;
    if (reads.length === 0 && tried.length === 0 && suggested === 0) return null;
    return e('div', { className: 'faust-field__hint faust-assistant__reads' },
      reads.length > 0 && e('div', null, TOOLS_TEXT.readLine(reads)),
      tried.length > 0 && e('div', null, TOOLS_TEXT.triedLine(tried)),
      suggested > 0 && e('div', null, TOOLS_TEXT.suggestedLine(suggested)));
  };

  const answerRow = (turn, question) => {
    if (turn.status === 'error') {
      return e('div', { key: turn.id, className: 'chat-message error' },
        e('div', { className: 'message-role' }, ASSISTANT_TEXT.error),
        e('div', { className: 'message-content' }, turn.error),
        readLines(turn));
    }
    if (turn.status === 'stopped' && !turn.text.trim()) {
      return e('div', { key: turn.id, className: 'faust-meta' }, turn.error || ASSISTANT_TEXT.stoppedEmpty, readLines(turn));
    }
    const actions = answerActions(turn, question, here);
    const row = (actions.draft || actions.suggest || actions.copy) && e('div', { className: 'faust-assistant__actions' },
      actions.draft && e(ActionButton, { label: ASSISTANT_TEXT.draft, title: actions.draft.title, reason: actions.draft.reason, onClick: () => insertDraft(turn, question) }),
      actions.suggest && e(ActionButton, { label: ASSISTANT_TEXT.suggest, title: actions.suggest.title, reason: actions.suggest.reason, onClick: () => suggest(turn, question) }),
      actions.copy && e(ActionButton, { label: copiedId === turn.id ? ASSISTANT_TEXT.copied : ASSISTANT_TEXT.copy, title: actions.copy.title, reason: null, onClick: () => copy(turn) }));
    const outTitle = leftOutTitles.get(turn.id);
    return e('div', { key: turn.id, className: 'chat-message assistant' },
      e('div', { className: 'message-role', title: turn.model || undefined }, speaker(turn)),
      turn.text
        // Shown without markdown's marks while it streams too (the finished answer is stored so: answerFromResult)
        ? e('div', { className: 'message-content is-selectable' }, plainAnswer(turn.text))
        : e('div', { className: 'streaming-indicator', 'aria-label': 'Odotetaan vastausta' },
          e('span', { className: 'dot' }), e('span', { className: 'dot' }), e('span', { className: 'dot' })),
      turn.note && e('div', { className: 'message-note' }, '— ' + turn.note),
      readLines(turn),
      row,
      outTitle && e('div', { className: 'faust-field__hint faust-assistant__left-out' }, ASSISTANT_TEXT.leftOut(outTitle)));
  };

  const questionRow = (turn) => e('div', { key: turn.id, className: 'chat-message user' },
    e('div', { className: 'message-role' }, ASSISTANT_TEXT.you),
    turn.target && e('div', { className: 'faust-excerpt', style: { marginBottom: 'var(--sp-2)' } },
      e('span', { className: 'faust-excerpt__text' }, turn.target.text.slice(0, 400))),
    e('div', { className: 'message-content is-selectable' }, turn.text));

  const leftOutTitles = new Map(history.leftOut.map(item => [item.answerId, item.title]));
  const foldedLine = history.folded > 0 && e('div', { key: 'folded', className: 'faust-field__hint faust-assistant__folded' }, ASSISTANT_TEXT.folded(history.folded));
  const conversation = [];
  turns.forEach((turn, index) => {
    if (foldedLine && history.keptFrom === index) conversation.push(foldedLine);
    if (turn.role === 'user') conversation.push(questionRow(turn));
    else conversation.push(answerRow(turn, index > 0 && turns[index - 1].role === 'user' ? turns[index - 1] : null));
  });
  if (foldedLine && history.keptFrom === null) conversation.push(foldedLine);

  const hideKey = shortcut('CmdOrCtrl+Shift+K');
  const keys = { newline: shortcut('Shift+X').replace(/X$/, 'Enter'), hide: hideKey };
  const placeholder = asking ? ASSISTANT_TEXT.placeholderAsking : hasSelection ? ASSISTANT_TEXT.placeholderSelection : ASSISTANT_TEXT.placeholder;
  const clearReason = busy ? ASSISTANT_TEXT.clearBusy : turns.length === 0 ? ASSISTANT_TEXT.clearEmpty : null;

  return e('div', { className: 'faust-panel' },
    e('div', { className: 'faust-panel__head' },
      e('div', { style: { minWidth: 0 } },
        e('div', { className: 'faust-panel__title' }, icons.star8({ size: 14 }), ASSISTANT_TEXT.title),
        e('div', { className: 'faust-meta' }, ASSISTANT_TEXT.gloss)),
      e('div', { className: 'faust-assistant__head-actions' },
        e('span', { title: clearReason || ASSISTANT_TEXT.clearTip, style: { display: 'inline-flex' } },
          e('button', { type: 'button', className: 'faust-btn faust-btn--quiet faust-btn--sm', disabled: !!clearReason, onClick: clear }, ASSISTANT_TEXT.clear)),
        // The right column's one head recipe (V 6.2): the 24px close button; the focus goes to the manuscript
        e(IconButton, { icon: 'close', size: 'sm', label: `${ASSISTANT_TEXT.hide} (${hideKey})`, onClick: onClose }))),

    // The model the next question goes to (the Proosa role's for Tekstipyyntö: the reading chosen under the field), and
    // Kysyvä tila
    e('div', { className: 'faust-assistant__strip' },
      e(AiModelBadge, { role, onOpenSettings: onOpenAISettings, config: aiConfig }),
      e('label', { className: 'faust-check', title: ASSISTANT_TEXT.askingHint },
        e('input', { type: 'checkbox', checked: asking === true, onChange: (ev) => { if (onAsking) onAsking(ev.target.checked); } }),
        ASSISTANT_TEXT.asking),
      // In a low window the hint stays on the checkbox's title only (the stylesheet hides this line: fix round 1, A-06)
      asking && e('div', { className: 'faust-field__hint faust-assistant__askhint' }, ASSISTANT_TEXT.askingHint)),

    e('div', { className: 'faust-panel__body faust-assistant__body', ref: bodyRef, onScroll: onBodyScroll, role: 'log', 'aria-label': 'Keskustelu' },
      turns.length === 0
        ? e(EmptyState, { icon: 'star8', title: ASSISTANT_TEXT.emptyTitle, hint: ASSISTANT_TEXT.emptyHint(folderCases(project).of) })
        : conversation),

    e('div', { className: 'faust-panel__foot faust-assistant__foot' },
      blocked && e(Callout, { role: 'hint' }, ASSISTANT_TEXT.noAI),
      hasSelection && e('div', { className: 'faust-excerpt' },
        e('span', { className: 'faust-excerpt__caption' }, ASSISTANT_TEXT.selection),
        e('span', { className: 'faust-excerpt__text' }, selection.text.slice(0, 400))),
      preview.rowProps && e(ContextRow, { ...preview.rowProps, sent: sent || undefined, tools: toolsView }),
      e('div', { className: 'faust-composer' },
        e('textarea', {
          ref: fieldRef,
          className: 'faust-textarea',
          rows: 2,
          value: input,
          'aria-label': ASSISTANT_TEXT.fieldLabel,
          placeholder,
          style: { resize: 'none' },
          onChange: (ev) => { if (onInput) onInput(ev.target.value); },
          onKeyDown: (ev) => {
            if (ev.key === 'Enter' && !ev.shiftKey && !(ev.nativeEvent && ev.nativeEvent.isComposing)) {
              ev.preventDefault();
              if (!sendReason && !busyRef.current) send();
            }
          }
        }),
        // Pressed while it listens, the button stops listening (V 4.1)
        voice && e(VoiceButton, {
          className: 'faust-btn--lg',
          state: voice.state,
          label: voice.label,
          title: voice.title,
          disabled: voice.disabled,
          onToggle: voice.onToggle
        }),
        busy
          ? e('button', { type: 'button', className: 'faust-btn faust-btn--lg', title: ASSISTANT_TEXT.stopTip, onClick: stop }, ASSISTANT_TEXT.stop)
          : e('span', { title: sendReason || ASSISTANT_TEXT.sendTip(keys), style: { display: 'inline-flex' } },
            e('button', { type: 'button', className: 'faust-btn faust-btn--primary faust-btn--lg', disabled: !!sendReason, onClick: send }, ASSISTANT_TEXT.send))),
      // How the typed question is read, as a choice (ruling D-1): the inference preselected, the author's press holds for
      // this question; not in Kysyvä tila. The key hint under it is hidden in a low window (A-06), and Lähetä's title
      // carries it whole
      reading && e('div', { className: 'faust-assistant__reading' },
        e('div', { className: 'faust-segmented', role: 'group', 'aria-label': ASSISTANT_TEXT.choiceLabel },
          CHOICES.map(option => e('button', {
            key: option.value,
            type: 'button',
            className: 'faust-segmented__option',
            'aria-pressed': reading.role === option.value,
            title: option.title,
            onMouseDown: keepFocus,
            onClick: () => setChoice(option.value)
          }, option.label))),
        e('span', { className: 'faust-meta', title: ASSISTANT_TEXT.choiceTip }, reading.note)),
      e('div', { className: 'faust-meta faust-assistant__keys' }, ASSISTANT_TEXT.keys(keys))));
}
