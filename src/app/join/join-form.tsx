'use client';

import { useState } from 'react';
import { WarningCircle } from '@phosphor-icons/react';
import { Field as FormField, Form, setInput, useForm } from '@formisch/react';
import { useMessages } from '@/i18n/client';
import { authMessages } from '@/i18n/messages/auth';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { ApiError, fetchJson } from '@/lib/query/errors';
import { useServiceMutation } from '@/lib/query/use-service';
import { INVITE_CODE_LENGTH } from '@/lib/client-status';
import { joinSchema, type JoinInput } from '@/lib/schemas/auth';

/**
 * Kare kodla girişin birinci adımı: davet kodunu kullanır. Kare koddan gelen kod hazır doldurulur;
 * elle de yazılabilir. Kod kullanılınca oturum açılır ve sayfa ikinci adıma (uygulamayı ana ekrana ekle)
 * geçer: adresten kod düşer, yenilense de kod yeniden denenmez. Geçiş tam sayfa yüklemesiyle: yeni sayfanın
 * manifest bağlantısı aktarım anahtarını taşır, iPhone ana ekrana eklerken onu okur. Hata alanın altında.
 * Telefonda başka bir danışanın oturumu açıksa uç kodu denemeden onay ister (428): uyarı formun üstünde çıkar,
 * "Devam" bu kez onayla yollar (o oturum kapanır, bu davetle girilir).
 */
export function JoinForm({ clientId, initialCode }: { clientId: string; initialCode: string }) {
  const t = useMessages(authMessages).join;
  const form = useForm({ schema: joinSchema, initialInput: { code: initialCode } });
  const [switching, setSwitching] = useState(false);

  const join = useServiceMutation({
    fn: ({ code, confirmed }: JoinInput & { confirmed: boolean }) =>
      fetchJson<{ ok: true }>('/api/join', {
        method: 'POST',
        body: JSON.stringify({ clientId, code, ...(confirmed ? { switch: true } : {}) }),
      }),
    onSuccess: () => {
      window.location.replace(`/join?c=${encodeURIComponent(clientId)}`);
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 428) setSwitching(true);
    },
    notify: 'none',
  });
  const asking = join.error instanceof ApiError && join.error.status === 428;
  const fieldError = asking ? null : join.error?.message;

  return (
    <Form
      of={form}
      className="flex flex-col gap-4"
      onSubmit={(output) => join.mutateAsync({ ...output, confirmed: switching }).catch(() => undefined)}>
      {asking ? (
        <Alert>
          <WarningCircle weight="fill" />
          <AlertDescription>{join.error?.message}</AlertDescription>
        </Alert>
      ) : null}
      <FormField of={form} path={['code']}>
        {(field) => (
          <Field data-invalid={Boolean(field.errors || fieldError) || undefined}>
            <FieldLabel htmlFor="code">{t.codeLabel}</FieldLabel>
            <Input
              {...field.props}
              id="code"
              className="h-12 text-center font-mono text-xl tracking-[0.3em] tabular-nums"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={INVITE_CODE_LENGTH + 2}
              value={field.input ?? ''}
              aria-invalid={Boolean(field.errors || fieldError) || undefined}
              onChange={(event) => setInput(form, { path: ['code'], input: event.currentTarget.value })}
            />
            <FieldDescription>{t.codeHint(INVITE_CODE_LENGTH)}</FieldDescription>
            <FieldError>{field.errors?.[0] ?? fieldError}</FieldError>
          </Field>
        )}
      </FormField>
      <Button type="submit" size="lg" className="h-12 w-full text-base" disabled={join.isPending || join.isSuccess}>
        {join.isPending || join.isSuccess ? <Spinner data-icon="inline-start" /> : null}
        {t.continue}
      </Button>
    </Form>
  );
}
