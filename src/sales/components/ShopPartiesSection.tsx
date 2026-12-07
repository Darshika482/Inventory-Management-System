import React, { useEffect, useMemo, useState } from 'react';
import { Check, ChevronRight, MapPin, Pencil, Phone, Plus, UserPlus, Users, X } from 'lucide-react';
import type { User } from '../../types';
import { AppModal } from '../../components/AppModal';
import { FormError, FormInput } from '../../components/FormInput';
import { describeDbError, type FriendlyError } from '../../lib/dbErrors';
import {
  deleteShopParty,
  fetchDueSales,
  fetchPaidOnAccount,
  fetchShopParties,
  fetchShopSettings,
  fetchUserNames,
  insertShopParty,
  updateShopParty,
} from '../db';
import { buildDueReminders } from '../reminders';
import { CustomerAccountModal } from './CustomerAccount';
import { BillDetailModal } from './SalesListSection';
import { EDIT_BILL_KEY, NEW_BILL_FOR_KEY } from './NewSaleSection';
import { shopCacheStore, writeCache } from '../cache';
import { ShowMoreButton, useShowMore } from '../../components/ShowMore';
import { loadLocalFirst } from '../../lib/localFirst';
import { useT } from '../i18n';
import { newId } from '../ids';
import { formatRupees, paiseToInput, parsePaise } from '../money';
import { GST_STATES, isValidGstin, stateFromGstin, stateName, toPhoneDigits } from '../states';
import type { PartyType, ShopParty, ShopSettings } from '../types';
import {
  ActionButton,
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  PageShell,
  PickerField,
  DeleteZone,
  SearchBox,
  Segmented,
} from './ui';

/** The customer list is shared with the bill screen, settings only lend the shop's state. */
const partiesCache = shopCacheStore<{ parties: ShopParty[]; settings: ShopSettings }>(['parties', 'settings']);

async function fetchPartiesPage() {
  const [parties, settings] = await Promise.all([fetchShopParties(), fetchShopSettings()]);
  return { parties, settings };
}

interface ShopPartiesSectionProps {
  currentUser: User;
  onNavigate?: (section: string) => void;
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

export function ShopPartiesSection({ currentUser, onNavigate, showToast }: ShopPartiesSectionProps) {
  const isOwner = currentUser.role === 'Admin';
  const { t } = useT();
  // Every customer, hidden ones too (old bills still show their names); the
  // list on screen leaves the hidden ones out. Opens with the copy saved on
  // this phone, then the fresh one.
  const [savedCopy] = useState(() => partiesCache.read() as { parties: ShopParty[]; settings: ShopSettings } | null);
  const [allParties, setAllParties] = useState<ShopParty[]>(savedCopy?.parties ?? []);
  const [shopState, setShopState] = useState(savedCopy?.settings.stateCode ?? '23');
  const [isLoading, setIsLoading] = useState(!savedCopy);
  const [isFresh, setIsFresh] = useState(false);
  const [loadError, setLoadError] = useState<FriendlyError | null>(null);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<ShopParty | 'new' | null>(null);
  // Owner: the customer whose bills and udhaar are open.
  const [viewing, setViewing] = useState<ShopParty | null>(null);
  // Owner: what each customer owes now (old balance + bills − paid on account).
  const [owed, setOwed] = useState<Map<string, number>>(() => new Map());
  // Owner: money received without a bill (towards the old balance), by customer; null until loaded.
  const [paidOld, setPaidOld] = useState<Map<string, number> | null>(null);
  const [settings, setSettings] = useState<ShopSettings | null>(savedCopy?.settings ?? null);
  const [userNames, setUserNames] = useState<Record<string, string>>({});

  const loadOwed = (list: ShopParty[]) => {
    if (!isOwner || list.length === 0) return;
    Promise.all([fetchDueSales(null), fetchPaidOnAccount()])
      .then(([dueBills, paidOnAccount]) => {
        const rows = buildDueReminders({ parties: list, dueBills, paidOnAccount });
        setOwed(new Map(rows.filter((r) => r.partyId).map((r) => [r.partyId as string, r.total])));
        setPaidOld(paidOnAccount);
      })
      .catch(() => {});
  };

  const load = async () => {
    // "Try again" after a failure: there is nothing to show meanwhile.
    if (loadError) setIsLoading(true);
    setLoadError(null);
    try {
      await loadLocalFirst(partiesCache, fetchPartiesPage, (data, fresh) => {
        setAllParties(data.parties);
        setShopState(data.settings.stateCode);
        setSettings(data.settings);
        if (fresh) loadOwed(data.parties);
        setIsLoading(false);
        if (fresh) setIsFresh(true);
      });
    } catch (err) {
      setLoadError(describeDbError(err, 'Customers could not be loaded'));
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void load();
    if (isOwner) {
      fetchUserNames()
        .then(setUserNames)
        .catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Changes made here reach the bill screen's saved list straight away.
  useEffect(() => {
    if (isFresh) writeCache('parties', allParties);
  }, [isFresh, allParties]);

  const parties = useMemo(() => allParties.filter((p) => p.isActive), [allParties]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return parties;
    const digits = q.replace(/\D/g, '');
    return parties.filter(
      (p) => p.name.toLowerCase().includes(q) || (digits.length > 0 && p.phone.replace(/\D/g, '').includes(digits))
    );
  }, [parties, search]);

  // A long customer list draws its first rows only.
  const shownParties = useShowMore(filtered, search);

  if (isLoading) return <LoadingState />;
  if (loadError) return <ErrorState error={loadError} onRetry={load} />;

  /**
   * The old balance still to pay: what it was, less what was paid or settled
   * towards it. Null for the owner until the payments are loaded, so a cleared
   * old balance never shows as owed. Staff see the old balance as saved.
   */
  const oldLeft = (party: ShopParty): number | null => {
    if (party.openingBalance <= 0 || !isOwner) return party.openingBalance;
    if (!paidOld) return null;
    return Math.max(0, party.openingBalance - (paidOld.get(party.id) ?? 0));
  };

  /** Opens the bill screen with a new bill for this customer. */
  const startBill = onNavigate
    ? (party: ShopParty) => {
        try {
          sessionStorage.setItem(NEW_BILL_FOR_KEY, party.id);
        } catch {
          showToast(t('newBillForFailed'), 'error');
          return;
        }
        onNavigate('shop-new-sale');
      }
    : undefined;

  const handleSaved = (party: ShopParty, isNew: boolean) => {
    setAllParties((prev) =>
      (isNew ? [...prev, party] : prev.map((p) => (p.id === party.id ? party : p))).sort((a, b) =>
        a.name.localeCompare(b.name)
      )
    );
    setEditing(null);
    if (viewing?.id === party.id) setViewing(party);
    showToast(t('partySaved', { name: party.name }), 'success');
  };

  return (
    <PageShell>
      <PageHeader
        title={t('partiesTitle')}
        icon={<Users className="h-5 w-5" />}
        actions={<ActionButton icon={<Plus className="h-5 w-5" />} label={t('addParty')} onClick={() => setEditing('new')} />}
      />

      <SearchBox value={search} onChange={setSearch} placeholder={t('searchParties')} />
      {isOwner && parties.length > 0 && <p className="-mt-2 px-1 text-sm text-slate-500">{t('acctOpenHint')}</p>}

      {parties.length === 0 ? (
        <EmptyState
          icon={<Users className="h-10 w-10" />}
          title={t('noParties')}
          hint={t('noPartiesHint')}
          action={<ActionButton icon={<Plus className="h-5 w-5" />} label={t('addParty')} onClick={() => setEditing('new')} />}
        />
      ) : filtered.length === 0 ? (
        <div className="p-8 text-center text-slate-500 text-base bg-white border border-slate-200 rounded-xl">
          {t('noMatch')}
        </div>
      ) : (
        <>
            <ul className="space-y-2 @3xl:grid @3xl:grid-cols-2 @3xl:gap-3 @3xl:space-y-0">
            {shownParties.visible.map((party) => (
              <li key={party.id}>
                <button
                  type="button"
                  onClick={() => (isOwner ? setViewing(party) : setEditing(party))}
                  className="w-full min-h-14 flex items-center gap-3 bg-white border border-slate-200 rounded-xl px-4 py-3 text-left hover:border-amber-300 cursor-pointer transition-colors"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-base font-bold text-slate-900 truncate">{party.name}</p>
                    <p className="text-sm text-slate-500 truncate flex items-center gap-1.5">
                      {party.phone && (
                        <>
                          <Phone className="h-3.5 w-3.5 shrink-0" />
                          {party.phone}
                        </>
                      )}
                      {party.stateCode !== shopState && (
                        <span className="px-2 py-0.5 text-xs font-bold rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                          {t('otherStateNote')}
                        </span>
                      )}
                    </p>
                    {(() => {
                      const old = oldLeft(party);
                      if (isOwner && (owed.get(party.id) ?? 0) > 0) {
                        return (
                          <p className="text-sm font-semibold mt-0.5 text-red-700">
                            {t('acctUdhaarLeft', { amount: formatRupees(owed.get(party.id) ?? 0) })}
                            {old !== null && old > 0 && (
                              <span className="font-normal text-slate-500">
                                {' · '}
                                {t(old < party.openingBalance ? 'oldBalanceLeftShort' : 'remindOld', { amount: formatRupees(old) })}
                              </span>
                            )}
                          </p>
                        );
                      }
                      if (old === null || old === 0) return null;
                      return (
                        <p className={`text-sm font-semibold mt-0.5 ${old > 0 ? 'text-red-700' : 'text-emerald-700'}`}>
                          {t(old > 0 && old < party.openingBalance ? 'oldBalanceLeftShort' : 'oldBalance', { amount: formatRupees(old) })}
                        </p>
                      );
                    })()}
                  </div>
                  <span className="shrink-0 px-2.5 py-1 text-xs font-bold rounded-full bg-slate-100 text-slate-600">
                    {t(`type_${party.partyType}`)}
                  </span>
                  {isOwner ? (
                    <ChevronRight className="h-5 w-5 text-slate-400 shrink-0" />
                  ) : (
                    <Pencil className="h-4 w-4 text-slate-400 shrink-0" />
                  )}
                </button>
              </li>
            ))}
          </ul>
          <ShowMoreButton hidden={shownParties.hidden} onMore={shownParties.showMore} label={t('showMore', { n: shownParties.hidden })} />
        </>
      )}

      <CustomerAccountModal
        party={viewing}
        parties={allParties}
        settings={settings}
        showToast={showToast}
        onClose={() => setViewing(null)}
        onEditDetails={(party) => setEditing(party)}
        onNewBill={startBill}
        onChanged={() => loadOwed(allParties)}
        renderBillDetail={({ bill, onClose, onPaid, onBilty }) => (
          <BillDetailModal
            bill={bill}
            userNames={userNames}
            partyPhone={viewing?.phone}
            canEdit={Boolean(onNavigate)}
            onEdit={(b) => {
              try {
                sessionStorage.setItem(EDIT_BILL_KEY, b.clientId);
              } catch {
                return;
              }
              onNavigate?.('shop-new-sale');
            }}
            showToast={showToast}
            onClose={onClose}
            onPaid={onPaid}
            onBilty={onBilty}
          />
        )}
      />

      <PartyFormModal
        open={editing !== null}
        party={editing === 'new' ? null : editing}
        defaultStateCode={shopState}
        canEditBalance={currentUser.role === 'Admin'}
        onClose={() => setEditing(null)}
        onSaved={handleSaved}
        onDeleted={(deleted, result) => {
          setAllParties((prev) =>
            result === 'hidden'
              ? prev.map((p) => (p.id === deleted.id ? { ...p, isActive: false } : p))
              : prev.filter((p) => p.id !== deleted.id)
          );
          setEditing(null);
          if (viewing?.id === deleted.id) setViewing(null);
          showToast(t(result === 'hidden' ? 'partyHidden' : 'partyDeleted', { name: deleted.name }), 'info');
        }}
      />
    </PageShell>
  );
}

// --- Add / change a customer ---

interface PartyFormModalProps {
  open: boolean;
  party: ShopParty | null;
  defaultStateCode: string;
  /** Only the owner sets the old balance. */
  canEditBalance: boolean;
  /** Quick add from the bill screen: just name and phone. */
  quick?: boolean;
  /** Pre-filled name, e.g. what was typed in the customer search. */
  initialName?: string;
  onClose: () => void;
  onSaved: (party: ShopParty, isNew: boolean) => void;
  /** Shown to the owner when changing a saved customer. */
  onDeleted?: (party: ShopParty, result: 'deleted' | 'hidden') => void;
}

function cleanPhone(phone: string): string {
  return phone.replace(/[\s-]/g, '').replace(/^\+91/, '');
}

export function PartyFormModal({
  open,
  party,
  defaultStateCode,
  canEditBalance,
  quick = false,
  initialName = '',
  onClose,
  onSaved,
  onDeleted,
}: PartyFormModalProps) {
  const { t } = useT();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [gstin, setGstin] = useState('');
  const [stateCode, setStateCode] = useState(defaultStateCode);
  const [partyType, setPartyType] = useState<PartyType>('customer');
  const [openingBalance, setOpeningBalance] = useState('');
  const [problem, setProblem] = useState<FriendlyError | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(party?.name ?? initialName);
    setPhone(party?.phone ?? '');
    setAddress(party?.address ?? '');
    setGstin(party?.gstin ?? '');
    setStateCode(party?.stateCode ?? defaultStateCode);
    setPartyType(party?.partyType ?? 'customer');
    setOpeningBalance(party && party.openingBalance !== 0 ? paiseToInput(party.openingBalance) : '');
    setProblem(null);
  }, [open, party, defaultStateCode, initialName]);

  const handleGstinChange = (value: string) => {
    const next = value.toUpperCase().replace(/\s/g, '');
    setGstin(next);
    const fromGstin = isValidGstin(next) ? stateFromGstin(next) : null;
    if (fromGstin) setStateCode(fromGstin);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setProblem(null);
    if (!name.trim()) return setProblem({ message: t('partyNameRequired'), detail: '' });
    const phoneDigits = cleanPhone(phone);
    if (phoneDigits && !/^\d{10}$/.test(phoneDigits)) return setProblem({ message: t('phoneInvalid'), detail: '' });
    if (gstin.trim() && !isValidGstin(gstin)) return setProblem({ message: t('gstinInvalid'), detail: '' });
    const balance = parsePaise(openingBalance || '0');
    if (balance === null) return setProblem({ message: t('rateInvalid'), detail: '' });

    const saved: ShopParty = {
      id: party?.id ?? newId(),
      name: name.trim(),
      phone: phoneDigits,
      address: address.trim(),
      gstin: gstin.trim(),
      stateCode,
      partyType,
      openingBalance: canEditBalance ? balance : party?.openingBalance ?? 0,
      isActive: party?.isActive ?? true,
    };

    setIsSaving(true);
    try {
      if (party) await updateShopParty(saved);
      else await insertShopParty(saved);
      onSaved(saved, !party);
    } catch (err) {
      setProblem(describeDbError(err, t('partySaveFailed')));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <AppModal
      open={open}
      onClose={onClose}
      title={quick ? t('quickAddTitle') : party ? t('editParty') : t('addParty')}
      description={quick ? t('quickAddHint') : undefined}
      icon={<UserPlus className="h-5 w-5" />}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <FormInput label={t('partyName')} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        <FormInput
          label={`${t('partyPhone')} ${t('optional')}`}
          type="tel"
          inputMode="numeric"
          maxLength={10}
          value={phone}
          onChange={(e) => setPhone(toPhoneDigits(e.target.value))}
          placeholder="98XXXXXXXX"
        />
        {!quick && (
          <>
            <FormInput
              label={`${t('partyAddress')} ${t('optional')}`}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
            />
            <FormInput
              label={`${t('partyGstin')} ${t('optional')}`}
              value={gstin}
              onChange={(e) => handleGstinChange(e.target.value)}
              maxLength={15}
              autoCapitalize="characters"
            />
            <PickerField
              label={t('state')}
              title={t('state')}
              icon={<MapPin className="h-5 w-5" />}
              value={stateCode}
              options={GST_STATES.map((s) => ({ value: s.code, label: s.name, description: s.code }))}
              onChange={setStateCode}
              searchable
            />
            {stateCode !== defaultStateCode && (
              <p className="text-sm font-semibold text-amber-800 -mt-2">
                {stateName(stateCode)} · {t('otherStateNote')}
              </p>
            )}
            <Segmented<PartyType>
              label={t('partyType')}
              value={partyType}
              options={[
                { value: 'customer', label: t('type_customer') },
                { value: 'supplier', label: t('type_supplier') },
                { value: 'both', label: t('type_both') },
              ]}
              onChange={setPartyType}
            />
            {canEditBalance && (
              <div className="space-y-1.5">
                <FormInput
                  label={t('openingBalance')}
                  inputMode="decimal"
                  value={openingBalance}
                  onChange={(e) => setOpeningBalance(e.target.value)}
                  placeholder="0"
                />
                <p className="text-sm text-slate-500 leading-relaxed">{t('openingBalanceHint')}</p>
              </div>
            )}
          </>
        )}

        {problem && <FormError message={problem.message} detail={problem.detail} />}

        <div className="flex flex-col-reverse sm:flex-row gap-2.5 pt-2">
          <ActionButton tone="secondary" icon={<X className="h-5 w-5" />} label={t('cancel')} onClick={onClose} className="sm:flex-1" />
          <ActionButton
            type="submit"
            icon={<Check className="h-5 w-5" />}
            label={isSaving ? t('saving') : t('save')}
            busy={isSaving}
            className="sm:flex-1"
          />
        </div>
        {party && onDeleted && canEditBalance && (
          <DeleteZone
            key={party.id}
            label={t('deleteParty')}
            confirmText={t('deletePartyConfirm', { name: party.name })}
            onConfirm={async () => {
              try {
                onDeleted(party, await deleteShopParty(party.id));
              } catch (err) {
                setProblem(describeDbError(err, t('deleteFailed')));
                throw err;
              }
            }}
          />
        )}
      </form>
    </AppModal>
  );
}
