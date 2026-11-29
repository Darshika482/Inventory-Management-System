/**
 * The bilty (lorry receipt) for goods sent to a customer: which transport,
 * the bilty / LR number, its date and a photo of it. Add it while the bill is
 * fresh or later, when the transport gives the bilty. The details can be read
 * from the bilty photo (as in Transport bills), or copied from a bilty already
 * saved under Transport bills.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Check, ListChecks, Search, Trash2, Truck, X } from 'lucide-react';
import { AppModal } from '../../components/AppModal';
import { DateField } from '../../components/DateField';
import { FormError, FormInput } from '../../components/FormInput';
import { ImageViewer } from '../../components/ImageViewer';
import { PhotoPicker } from '../../components/PhotoPicker';
import { fetchTransportBills, uploadBillPhoto } from '../../lib/database';
import { describeDbError, type FriendlyError } from '../../lib/dbErrors';
import { extractTransportBillFromImage, PhotoReadError } from '../../lib/extractBill';
import { playSuccessChime, unlockSound } from '../../lib/sounds';
import type { TransportBill } from '../../types';
import { setSaleBiltyRpc } from '../db';
import { billLabel, formatBillDate } from '../fy';
import { useT } from '../i18n';
import type { SaleBilty, ShopInvoice } from '../types';
import { ActionButton } from './ui';

interface BiltyEditorProps {
  /** The bill to add the bilty to; null keeps the sheet closed. */
  bill: Pick<ShopInvoice, 'clientId' | 'billNumber' | 'partyName' | 'bilty'> | null;
  onClose: () => void;
  /** Saved on the server: the bill's bilty now (null: taken off). */
  onSaved: (bilty: SaleBilty | null) => void;
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

/** "VRL Logistics · Bilty 45821 · 5 Nov 2026" */
export function biltyText(bilty: SaleBilty, t: ReturnType<typeof useT>['t']): string {
  return [
    bilty.transportName,
    bilty.biltyNo ? t('biltyNoShort', { no: bilty.biltyNo }) : '',
    bilty.biltyDate ? formatBillDate(bilty.biltyDate) : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

export function BiltyEditor({ bill, onClose, onSaved, showToast }: BiltyEditorProps) {
  const { t } = useT();
  const [transportName, setTransportName] = useState('');
  const [biltyNo, setBiltyNo] = useState('');
  const [biltyDate, setBiltyDate] = useState('');
  const [savedPhotoUrl, setSavedPhotoUrl] = useState<string | null>(null);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [isReading, setIsReading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [problem, setProblem] = useState<FriendlyError | null>(null);
  const [photoOpen, setPhotoOpen] = useState(false);
  // Bilties saved under Transport bills, to copy one from.
  const [transportBills, setTransportBills] = useState<TransportBill[] | null>(null);
  const [picking, setPicking] = useState(false);
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (!bill) return;
    setTransportName(bill.bilty?.transportName ?? '');
    setBiltyNo(bill.bilty?.biltyNo ?? '');
    setBiltyDate(bill.bilty?.biltyDate ?? '');
    setSavedPhotoUrl(bill.bilty?.photoUrl ?? null);
    setPhotoFile(null);
    setProblem(null);
    setPicking(false);
    setSearch('');
    // The transport names already used, as suggestions; and the list to pick from.
    fetchTransportBills()
      .then(setTransportBills)
      .catch(() => setTransportBills([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bill?.clientId]);

  const transportNames = useMemo(
    () => [...new Set((transportBills ?? []).map((b) => b.transportName.trim()).filter(Boolean))].sort(),
    [transportBills]
  );

  const shownTransportBills = useMemo(() => {
    const list = transportBills ?? [];
    const q = search.trim().toLowerCase();
    if (!q) return list.slice(0, 50);
    return list
      .filter((b) => [b.biltyNo, b.transportName, b.partyName, b.item].some((v) => v.toLowerCase().includes(q)))
      .slice(0, 50);
  }, [transportBills, search]);

  const readPhoto = async () => {
    if (!photoFile) return;
    unlockSound();
    setIsReading(true);
    setProblem(null);
    try {
      const read = await extractTransportBillFromImage(photoFile);
      if (read.transportName) setTransportName(read.transportName);
      if (read.biltyNo) setBiltyNo(read.biltyNo);
      if (read.receivedDate) setBiltyDate(read.receivedDate);
      playSuccessChime();
      showToast(t('biltyReadDone'), 'info');
    } catch (err) {
      showToast(err instanceof PhotoReadError ? err.message : t('biltyReadFailed'), 'error');
    } finally {
      setIsReading(false);
    }
  };

  const pickTransportBill = (source: TransportBill) => {
    setTransportName(source.transportName);
    setBiltyNo(source.biltyNo);
    setBiltyDate(source.receivedDate || '');
    setSavedPhotoUrl(source.photoUrl);
    setPhotoFile(null);
    setPicking(false);
  };

  const save = async (remove = false) => {
    if (!bill) return;
    setProblem(null);
    if (!remove && !transportName.trim() && !biltyNo.trim()) {
      setProblem({ message: t('biltyNeedSomething'), detail: '' });
      return;
    }
    setIsSaving(true);
    try {
      let photoUrl = savedPhotoUrl;
      if (!remove && photoFile) {
        const uploaded = await uploadBillPhoto(photoFile, 'transport');
        if (uploaded) photoUrl = uploaded;
        else showToast(t('biltyPhotoNotUploaded'), 'info');
      }
      const bilty: SaleBilty | null = remove
        ? null
        : { transportName: transportName.trim(), biltyNo: biltyNo.trim(), biltyDate, photoUrl };
      await setSaleBiltyRpc(bill.clientId, bilty);
      onSaved(bilty);
      showToast(remove ? t('biltyRemoved') : t('biltySaved', { bill: billLabel(bill.billNumber) ?? '' }), 'success');
    } catch (err) {
      const code = (err as { code?: string })?.code;
      setProblem(code === 'PGRST202' ? { message: t('biltyNeedsSql'), detail: '' } : describeDbError(err, t('biltySaveFailed')));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <AppModal
      open={Boolean(bill)}
      onClose={onClose}
      title={bill?.bilty ? t('biltyChange') : t('biltyAdd')}
      description={bill ? [billLabel(bill.billNumber), bill.partyName].filter(Boolean).join(' · ') : undefined}
      icon={<Truck className="h-5 w-5" />}
    >
      {picking ? (
        <div className="space-y-3" data-testid="bilty-pick">
          <div className="flex h-12 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3">
            <Search className="h-4 w-4 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('biltyPickSearch')}
              className="min-w-0 flex-1 bg-transparent text-base focus:outline-none"
              autoFocus
            />
          </div>
          {transportBills === null ? (
            <p className="py-6 text-center text-sm text-slate-500">{t('loading')}</p>
          ) : shownTransportBills.length === 0 ? (
            <p className="py-6 text-center text-sm text-slate-500">{transportBills.length === 0 ? t('biltyPickNone') : t('noMatch')}</p>
          ) : (
            <ul className="rounded-xl border border-slate-200 divide-y divide-slate-100 overflow-hidden">
              {shownTransportBills.map((b) => (
                <li key={b.id}>
                  <button
                    type="button"
                    onClick={() => pickTransportBill(b)}
                    className="w-full min-h-14 flex items-center gap-3 px-3 py-2 text-left cursor-pointer hover:bg-amber-50/60"
                  >
                    {b.photoUrl ? (
                      <img src={b.photoUrl} alt="" className="h-11 w-11 shrink-0 rounded-lg object-cover border border-slate-200" />
                    ) : (
                      <span className="h-11 w-11 shrink-0 rounded-lg bg-slate-100 flex items-center justify-center text-slate-400">
                        <Truck className="h-5 w-5" />
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block text-base font-bold text-slate-900 truncate">
                        {b.biltyNo ? t('biltyNoShort', { no: b.biltyNo }) : t('biltyNoNumber')} · {b.transportName}
                      </span>
                      <span className="block text-sm text-slate-500 truncate">
                        {[b.receivedDate ? formatBillDate(b.receivedDate) : '', b.partyName, b.item].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <ActionButton tone="secondary" icon={<X className="h-5 w-5" />} label={t('cancel')} onClick={() => setPicking(false)} className="w-full" />
        </div>
      ) : (
        <div className="space-y-4" data-testid="bilty-editor">
          {savedPhotoUrl && !photoFile && (
            <button
              type="button"
              onClick={() => setPhotoOpen(true)}
              className="w-full flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 p-2 text-left cursor-pointer hover:border-amber-300"
            >
              <img src={savedPhotoUrl} alt="" className="h-16 w-16 rounded-lg object-cover border border-slate-200" />
              <span className="text-sm font-bold text-slate-700">{t('biltySeePhoto')}</span>
            </button>
          )}
          <PhotoPicker
            label={savedPhotoUrl ? t('biltyReplacePhoto') : t('biltyAddPhoto')}
            file={photoFile}
            onSelect={setPhotoFile}
            onAutoFill={readPhoto}
            isExtracting={isReading}
            autoFillLabel={t('biltyFillFromPhoto')}
            inputId="sale-bilty-photo-input"
          />
          <button
            type="button"
            onClick={() => setPicking(true)}
            className="w-full min-h-12 flex items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 text-sm font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
            data-testid="bilty-pick-open"
          >
            <ListChecks className="h-4 w-4" />
            {t('biltyPickFromTransport')}
          </button>

          <div className="space-y-1.5">
            <FormInput
              label={t('biltyTransport')}
              value={transportName}
              onChange={(e) => setTransportName(e.target.value)}
              placeholder="e.g. VRL Logistics"
              list="sale-bilty-transport-names"
              disabled={isSaving}
            />
            <datalist id="sale-bilty-transport-names">
              {transportNames.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </div>
          <FormInput
            label={t('biltyNumber')}
            value={biltyNo}
            onChange={(e) => setBiltyNo(e.target.value)}
            placeholder="e.g. 45821"
            autoCapitalize="characters"
            disabled={isSaving}
            data-testid="bilty-number"
          />
          <DateField label={t('biltyDate')} value={biltyDate} onChange={setBiltyDate} disabled={isSaving} accent="amber" />

          {problem && <FormError message={problem.message} detail={problem.detail} />}

          <ActionButton
            size="lg"
            icon={<Check className="h-5 w-5" />}
            label={isSaving ? t('saving') : t('biltySave')}
            busy={isSaving}
            onClick={() => save()}
            className="w-full"
            data-testid="bilty-save"
          />
          {bill?.bilty && (
            <button
              type="button"
              onClick={() => save(true)}
              disabled={isSaving}
              className="w-full min-h-11 flex items-center justify-center gap-1.5 rounded-xl text-sm font-bold text-red-700 hover:bg-red-50 cursor-pointer disabled:opacity-50"
            >
              <Trash2 className="h-4 w-4" />
              {t('biltyRemove')}
            </button>
          )}
        </div>
      )}
      <ImageViewer
        open={photoOpen && Boolean(savedPhotoUrl)}
        src={savedPhotoUrl}
        title={t('biltyPhoto')}
        subtitle={biltyNo ? t('biltyNoShort', { no: biltyNo }) : undefined}
        downloadName={`Bilty-${biltyNo || 'photo'}`}
        onClose={() => setPhotoOpen(false)}
      />
    </AppModal>
  );
}
