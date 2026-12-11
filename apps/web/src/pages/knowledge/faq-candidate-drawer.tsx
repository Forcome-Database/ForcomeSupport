import {
  ALL_INTENTS_LABEL,
  FAQ_ANSWER_MAX,
  FAQ_QUESTION_MAX,
  faqMessages,
  intentLabels,
  intents as allIntents,
  knowledgeLayerLabels,
  knowledgeLayers,
  reviewerRoleOf,
  type FaqDraft,
  type Intent,
  type KnowledgeLayer,
} from '@forcome/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RotateCw, Sparkles } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { AiBadge } from '@/components/ai-badge';
import { FormField, useFocusField } from '@/components/form-field';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Sheet, SheetBody, SheetContent, SheetFooter, SheetHeader } from '@/components/ui/sheet';
import { Textarea } from '@/components/ui/textarea';
import { UnsavedChangesDialog } from '@/components/unsaved-changes-dialog';
import { api, ApiRequestError } from '@/lib/api';
import { formatDayClock } from '@/lib/channel';
import { useCurrentMember } from '@/lib/current-member';
import { KNOWLEDGE_QUERY_KEY, knowledgeOverviewQuery } from '@/lib/knowledge';
import { dismissToast, showError, showSuccess } from '@/lib/notify';
import { endSessionIfUnauthenticated } from '@/lib/session';
import { TICKETS_QUERY_KEY } from '@/lib/tickets';
import { CheckDropdown } from './entry-drawer';
import { FAQ_DRAWER, LEAVE } from './p16-copy';

/*
 * P05 已解决、已关闭工单「更多 → 标记为 FAQ 候选」的右侧抽屉（K29 ⑤；PRD P05「操作」、R-KB-03、AC-AI-38）：
 * 打开即 ✦ 起草问答（POST /api/ai/tickets/{n}/faq-draft，界面一档 30 秒），顶部写「✦ 问答起草 · 时刻 · 依据」；问题、答案、
 * 归入（默认沉淀问答）、适用意图（✦ 预填）。坐席可改后提交，进 P16「待审核」，按层分给审核人（底部写「分给知识库负责人赵倩」）。
 * 起草没生成出来（503）就地提示「AI 暂时没有生成出来」带「重试」，也可以自己写。提交带 request_id（打开时生成，重试沿用）幂等；
 * 问题、答案必填，带客户个人信息的服务端 400 写在字段下。起草好时坐席已经动过的就不覆盖。
 */

interface FaqFormValues {
  question: string;
  answer: string;
  layer: KnowledgeLayer;
  intents: Intent[];
}

const FIELDS = ['question', 'answer', 'layer', 'intents'] as const;
type FaqField = (typeof FIELDS)[number];

const EMPTY: FaqFormValues = { question: '', answer: '', layer: 'faq', intents: [] };

function formOf(draft: FaqDraft): FaqFormValues {
  return {
    question: draft.question,
    answer: draft.answer,
    layer: 'faq',
    intents: [...draft.intents],
  };
}

export function FaqCandidateDrawer({
  number,
  open,
  onClose,
}: {
  number: string;
  open: boolean;
  onClose: () => void;
}) {
  if (!open) return null;
  return <FaqCandidateDrawerContent number={number} onClose={onClose} />;
}

function FaqCandidateDrawerContent({ number, onClose }: { number: string; onClose: () => void }) {
  const queryClient = useQueryClient();
  const member = useCurrentMember();
  const ids = useId();
  const fieldId = (name: FaqField) => `${ids}-${name}`;
  const [requestId] = useState(() => crypto.randomUUID());
  const [leaving, setLeaving] = useState(false);
  const focusField = useFocusField();
  const draft = useQuery({
    queryKey: ['faq-draft', number, requestId],
    queryFn: ({ signal }) => api.faqDraft(number, signal),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  const overview = useQuery(knowledgeOverviewQuery);
  const form = useForm<FaqFormValues>({ defaultValues: EMPTY, shouldFocusError: false });
  const { control, register, handleSubmit, formState, setError, clearErrors, reset } = form;
  const layer = useWatch({ control, name: 'layer' });

  // 起草好了填进表单；坐席已经动过的不覆盖
  useEffect(() => {
    if (draft.data && !formState.isDirty) reset(formOf(draft.data));
  }, [draft.data, formState.isDirty, reset]);

  const submit = useMutation({
    mutationFn: (values: FaqFormValues) =>
      api.submitFaqCandidate(number, {
        requestId,
        memberId: member.id,
        question: values.question.trim(),
        answer: values.answer.trim(),
        layer: values.layer,
        intents: allIntents.filter((i) => values.intents.includes(i)),
        ai: draft.data ?? null,
      }),
  });

  function showFieldErrors(fields: Readonly<Record<string, string>>): boolean {
    const failed = FIELDS.filter((field) => fields[field]);
    for (const field of failed) setError(field, { type: 'server', message: fields[field] });
    if (failed[0]) focusField(fieldId(failed[0]));
    return failed.length > 0;
  }

  async function onSubmit(values: FaqFormValues) {
    const errors: Record<string, string> = {};
    if (!values.question.trim()) errors.question = faqMessages.question;
    if (!values.answer.trim()) errors.answer = faqMessages.answer;
    if (showFieldErrors(errors)) return;
    const attempt = async () => {
      const result = await submit.mutateAsync(values);
      dismissToast('faq-candidate-submit');
      void queryClient.invalidateQueries({ queryKey: KNOWLEDGE_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: TICKETS_QUERY_KEY });
      showSuccess({
        title: FAQ_DRAWER.submitted,
        description: result.mergedInto
          ? FAQ_DRAWER.merged(result.mergedInto)
          : FAQ_DRAWER.submittedDescription,
      });
      onClose();
    };
    try {
      await attempt();
    } catch (error) {
      if (endSessionIfUnauthenticated(queryClient, error)) return;
      if (error instanceof ApiRequestError && error.status === 400 && error.fields) {
        if (showFieldErrors(error.fields)) return;
      }
      showError({
        id: 'faq-candidate-submit',
        action: FAQ_DRAWER.failedAction,
        error,
        description: FAQ_DRAWER.failedDescription,
        ...(error instanceof ApiRequestError && error.status < 500 ? {} : { retry: attempt }),
      });
    }
  }

  const role = reviewerRoleOf(layer);
  const reviewers = (overview.data?.owners ?? [])
    .filter((owner) => owner.roles.includes(role))
    .map((owner) => owner.name);
  const aiFilled = draft.data !== undefined;
  const requestClose = () => (formState.isDirty ? setLeaving(true) : onClose());
  const onSave = handleSubmit(onSubmit);
  const errorOf = (field: FaqField) => formState.errors[field]?.message;

  return (
    <Sheet open onOpenChange={(next) => !next && requestClose()}>
      <SheetContent className="w-130" data-testid="faq-candidate-drawer">
        <SheetHeader title={FAQ_DRAWER.menu} />
        <form
          noValidate
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => void onSave(event)}
        >
          <SheetBody>
            {draft.isPending && (
              <p className="flex items-center gap-1.5 text-12 text-muted-foreground" role="status">
                <Sparkles className="size-3.5 animate-pulse text-primary" strokeWidth={2} />
                {FAQ_DRAWER.drafting}
              </p>
            )}
            {draft.data && (
              <div className="flex min-w-0 items-center gap-2 text-12 text-muted-foreground">
                <AiBadge>{FAQ_DRAWER.aiBadge}</AiBadge>
                <span className="min-w-0 truncate" title={draft.data.basis}>
                  {FAQ_DRAWER.basis(formatDayClock(draft.data.generatedAt), draft.data.basis)}
                </span>
              </div>
            )}
            {draft.isError && (
              <div
                className="flex items-center justify-between gap-3 rounded-lg border border-warning-line bg-warning-soft px-3 py-2 text-12"
                role="alert"
              >
                <span className="text-warning-text">
                  <span className="font-semibold">{faqMessages.draftFailed}</span>
                  <span className="ml-1.5">{FAQ_DRAWER.writeYourself}</span>
                </span>
                <Button
                  type="button"
                  variant="text-link"
                  size="text"
                  onClick={() => void draft.refetch()}
                >
                  <RotateCw />
                  {FAQ_DRAWER.retry}
                </Button>
              </div>
            )}
            <FormField
              label={FAQ_DRAWER.question}
              htmlFor={fieldId('question')}
              error={errorOf('question')}
            >
              <Input
                id={fieldId('question')}
                autoComplete="off"
                maxLength={FAQ_QUESTION_MAX}
                aria-invalid={errorOf('question') ? true : undefined}
                {...register('question', { onChange: () => clearErrors('question') })}
              />
            </FormField>
            <FormField
              label={FAQ_DRAWER.answer}
              htmlFor={fieldId('answer')}
              error={errorOf('answer')}
            >
              <Textarea
                id={fieldId('answer')}
                className="min-h-24"
                maxLength={FAQ_ANSWER_MAX}
                aria-invalid={errorOf('answer') ? true : undefined}
                {...register('answer', { onChange: () => clearErrors('answer') })}
              />
            </FormField>
            <div className="grid grid-cols-2 items-start gap-3">
              <FormField label={FAQ_DRAWER.layer} htmlFor={fieldId('layer')}>
                <Controller
                  control={control}
                  name="layer"
                  render={({ field }) => (
                    <Select
                      value={field.value}
                      onValueChange={(value) => value && field.onChange(value)}
                    >
                      <SelectTrigger ref={field.ref} id={fieldId('layer')}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {knowledgeLayers.map((l) => (
                          <SelectItem key={l} value={l}>
                            {knowledgeLayerLabels[l]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
              </FormField>
              <FormField
                label={FAQ_DRAWER.intents}
                htmlFor={fieldId('intents')}
                note={aiFilled ? FAQ_DRAWER.aiMark : undefined}
              >
                <Controller
                  control={control}
                  name="intents"
                  render={({ field }) => (
                    <CheckDropdown
                      id={fieldId('intents')}
                      ref={field.ref}
                      value={field.value}
                      options={allIntents.map((i) => ({ value: i, label: intentLabels[i] }))}
                      allLabel={ALL_INTENTS_LABEL}
                      onChange={field.onChange}
                    />
                  )}
                />
              </FormField>
            </div>
          </SheetBody>
          <SheetFooter className="justify-between">
            <span className="min-w-0 truncate text-12 text-muted-foreground">
              {FAQ_DRAWER.note(role, reviewers)}
            </span>
            <div className="flex shrink-0 items-center gap-2">
              <Button type="button" variant="ghost" onClick={requestClose}>
                {FAQ_DRAWER.cancel}
              </Button>
              <Button type="submit" loading={submit.isPending}>
                {FAQ_DRAWER.submit}
              </Button>
            </div>
          </SheetFooter>
        </form>
      </SheetContent>
      <UnsavedChangesDialog
        open={leaving}
        onOpenChange={setLeaving}
        description={LEAVE.faq}
        onDiscard={() => {
          setLeaving(false);
          onClose();
        }}
        onSaveAndLeave={() => {
          setLeaving(false);
          void onSave();
        }}
      />
    </Sheet>
  );
}
