"use client";

import { useRouter } from "@/i18n/navigation";
import { useState } from "react";

import {
  createSiteTypeAction,
  deleteSiteTypeAction,
  updateSiteTypeAction,
} from "@/app/actions/site-types";
import { ErrorAlert } from "@/components/alerts/ErrorAlert";
import { DeleteButtonWithConfirmation } from "@/components/dialogs/DeleteButtonWithConfirmation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { SiteType } from "@/entities/site-type";
import {
  SiteTypeMissingField,
  translateErrorCode,
  withErrorReference,
} from "@/lib/errors";
import {
  formatProtectedSiteTypeCodes,
  isProtectedSiteTypeCode,
  SITE_TYPE_CODE_MAX_LENGTH,
  SITE_TYPE_LABEL_MAX_LENGTH,
} from "@/lib/site-types/code";
import { siteTypeLabel } from "@/lib/site-types/attributes";
import { useLocale, useTranslations } from "next-intl";

type Props = {
  initialSiteTypes: SiteType[];
};

type DraftAttrs = {
  label_en: string;
  label_fr: string;
  is_lodging: boolean;
  requires_max_rig: boolean;
  allows_driveway: boolean;
  guest_filterable: boolean;
};

function attrsFromSiteType(siteType: SiteType): DraftAttrs {
  return {
    label_en: siteType.label_en,
    label_fr: siteType.label_fr,
    is_lodging: siteType.is_lodging,
    requires_max_rig: siteType.requires_max_rig,
    allows_driveway: siteType.allows_driveway,
    guest_filterable: siteType.guest_filterable,
  };
}

const EMPTY_CREATE: DraftAttrs & { code: string } = {
  code: "",
  label_en: "",
  label_fr: "",
  is_lodging: false,
  requires_max_rig: false,
  allows_driveway: true,
  guest_filterable: false,
};

function applyLodgingDefaults<T extends DraftAttrs>(
  draft: T,
  lodging: boolean,
): T {
  if (!lodging) return { ...draft, is_lodging: false };
  return {
    ...draft,
    is_lodging: true,
    requires_max_rig: false,
    allows_driveway: false,
  };
}

type AttrCheckboxLabels = {
  isLodging: string;
  requiresMaxRig: string;
  allowsDriveway: string;
  guestFilterable: string;
};

function SiteTypeAttrCheckboxes({
  value,
  onChange,
  idPrefix,
  disabled,
  labels,
}: {
  value: DraftAttrs;
  onChange: (next: DraftAttrs) => void;
  idPrefix: string;
  disabled: boolean;
  labels: AttrCheckboxLabels;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="flex items-center gap-2">
        <Checkbox
          id={`${idPrefix}-lodging`}
          checked={value.is_lodging}
          disabled={disabled}
          onCheckedChange={(checked) =>
            onChange(applyLodgingDefaults(value, checked === true))
          }
        />
        <Label htmlFor={`${idPrefix}-lodging`} className="font-normal">
          {labels.isLodging}
        </Label>
      </div>
      <div className="flex items-center gap-2">
        <Checkbox
          id={`${idPrefix}-max-rig`}
          checked={value.requires_max_rig}
          disabled={disabled || value.is_lodging}
          onCheckedChange={(checked) =>
            onChange({ ...value, requires_max_rig: checked === true })
          }
        />
        <Label htmlFor={`${idPrefix}-max-rig`} className="font-normal">
          {labels.requiresMaxRig}
        </Label>
      </div>
      <div className="flex items-center gap-2">
        <Checkbox
          id={`${idPrefix}-driveway`}
          checked={value.allows_driveway}
          disabled={disabled || value.is_lodging}
          onCheckedChange={(checked) =>
            onChange({ ...value, allows_driveway: checked === true })
          }
        />
        <Label htmlFor={`${idPrefix}-driveway`} className="font-normal">
          {labels.allowsDriveway}
        </Label>
      </div>
      <div className="flex items-center gap-2">
        <Checkbox
          id={`${idPrefix}-guest`}
          checked={value.guest_filterable}
          disabled={disabled}
          onCheckedChange={(checked) =>
            onChange({ ...value, guest_filterable: checked === true })
          }
        />
        <Label htmlFor={`${idPrefix}-guest`} className="font-normal">
          {labels.guestFilterable}
        </Label>
      </div>
    </div>
  );
}

export default function SiteTypesClient({ initialSiteTypes }: Props) {
  const tc = useTranslations("common");
  const t_siteTypes = useTranslations("siteTypes");
  const t_errors = useTranslations("errors");
  const locale = useLocale();

  const [createForm, setCreateForm] = useState(EMPTY_CREATE);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<DraftAttrs | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const router = useRouter();
  const protectedCodesLabel = formatProtectedSiteTypeCodes(locale);

  const siteTypeFieldMessages = {
    [SiteTypeMissingField.code]: t_siteTypes("errors.codeRequired"),
    [SiteTypeMissingField.labelEn]: t_siteTypes("errors.labelEnRequired"),
    [SiteTypeMissingField.labelFr]: t_siteTypes("errors.labelFrRequired"),
  };
  const siteTypeFieldTooLongMessages = {
    [SiteTypeMissingField.code]: t_siteTypes("errors.codeTooLong", {
      max: SITE_TYPE_CODE_MAX_LENGTH,
    }),
    [SiteTypeMissingField.labelEn]: t_siteTypes("errors.labelTooLong", {
      max: SITE_TYPE_LABEL_MAX_LENGTH,
    }),
    [SiteTypeMissingField.labelFr]: t_siteTypes("errors.labelTooLong", {
      max: SITE_TYPE_LABEL_MAX_LENGTH,
    }),
  };

  const showActionError = (
    errorCode: string | undefined,
    details: Record<string, unknown> | undefined,
  ) => {
    const message =
      details?.reason === "site_type_code_protected"
        ? t_siteTypes("errors.systemCodeProtected", {
            codes: protectedCodesLabel,
          })
        : details?.reason === "site_type_sites_incompatible"
          ? t_siteTypes("errors.sitesIncompatible")
          : details?.reason === "invalid_format"
            ? t_siteTypes("errors.codeInvalidFormat")
            : translateErrorCode(errorCode, t_errors, tc("error"), details, {
                fieldMessages: siteTypeFieldMessages,
                fieldTooLongMessages: siteTypeFieldTooLongMessages,
              });
    setError(
      withErrorReference(message, details, (errorId) =>
        tc("errorReference", { errorId }),
      ),
    );
  };

  const attrLabels: AttrCheckboxLabels = {
    isLodging: t_siteTypes("form.isLodging"),
    requiresMaxRig: t_siteTypes("form.requiresMaxRig"),
    allowsDriveway: t_siteTypes("form.allowsDriveway"),
    guestFilterable: t_siteTypes("form.guestFilterable"),
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createForm.code.trim()) return;

    setSubmitting(true);
    setError(null);

    try {
      const result = await createSiteTypeAction({
        code: createForm.code.trim(),
        label_en: createForm.label_en,
        label_fr: createForm.label_fr,
        is_lodging: createForm.is_lodging,
        requires_max_rig: createForm.requires_max_rig,
        allows_driveway: createForm.allows_driveway,
        guest_filterable: createForm.guest_filterable,
      });

      if (!result.success) {
        showActionError(result.errorCode, result.details);
      } else {
        setCreateForm(EMPTY_CREATE);
        router.refresh();
      }
    } catch {
      setError(tc("error"));
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdate = async (id: string) => {
    if (!editForm) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await updateSiteTypeAction({
        id,
        ...editForm,
      });
      if (!result.success) {
        showActionError(result.errorCode, result.details);
      } else {
        setEditingId(null);
        setEditForm(null);
        router.refresh();
      }
    } catch {
      setError(tc("error"));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (id: string) => {
    setSubmitting(true);
    setError(null);

    try {
      const result = await deleteSiteTypeAction(id);

      if (!result.success) {
        showActionError(result.errorCode, result.details);
      } else {
        router.refresh();
      }
    } catch {
      setError(tc("error"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-8">
      <ErrorAlert errorMsg={error}></ErrorAlert>

      <p className="text-sm text-muted-foreground max-w-3xl">
        {t_siteTypes("hints.customTypes")}
      </p>

      <form onSubmit={handleCreate} className="space-y-4 max-w-2xl">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="site-type-code">
              {t_siteTypes("form.codeLabel")}
            </Label>
            <Input
              id="site-type-code"
              value={createForm.code}
              onChange={(e) =>
                setCreateForm((prev) => ({ ...prev, code: e.target.value }))
              }
              placeholder={t_siteTypes("form.createCodePlaceholder")}
              maxLength={SITE_TYPE_CODE_MAX_LENGTH}
              disabled={submitting}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="site-type-label-en">
              {t_siteTypes("form.labelEn")}
            </Label>
            <Input
              id="site-type-label-en"
              value={createForm.label_en}
              onChange={(e) =>
                setCreateForm((prev) => ({ ...prev, label_en: e.target.value }))
              }
              placeholder={t_siteTypes("form.labelEnPlaceholder")}
              maxLength={SITE_TYPE_LABEL_MAX_LENGTH}
              disabled={submitting}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="site-type-label-fr">
              {t_siteTypes("form.labelFr")}
            </Label>
            <Input
              id="site-type-label-fr"
              value={createForm.label_fr}
              onChange={(e) =>
                setCreateForm((prev) => ({ ...prev, label_fr: e.target.value }))
              }
              placeholder={t_siteTypes("form.labelFrPlaceholder")}
              maxLength={SITE_TYPE_LABEL_MAX_LENGTH}
              disabled={submitting}
              required
            />
          </div>
        </div>
        <SiteTypeAttrCheckboxes
          idPrefix="create"
          value={createForm}
          disabled={submitting}
          labels={attrLabels}
          onChange={(next) => setCreateForm((prev) => ({ ...prev, ...next }))}
        />
        <Button
          type="submit"
          disabled={
            submitting ||
            !createForm.code.trim() ||
            !createForm.label_en.trim() ||
            !createForm.label_fr.trim()
          }
        >
          {submitting ? tc("processing") : tc("add")}
        </Button>
      </form>

      {initialSiteTypes.length === 0 ? (
        <div className="rounded-lg border border-dashed p-10 text-center">
          <p className="text-muted-foreground text-lg font-medium">
            {t_siteTypes("noResult")}
          </p>
        </div>
      ) : (
        <div className="rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t_siteTypes("singular")}</TableHead>
                <TableHead>{t_siteTypes("table.attributes")}</TableHead>
                <TableHead className="text-right">{tc("actions")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {initialSiteTypes.map((siteType) => {
                const protectedCode = isProtectedSiteTypeCode(siteType.code);
                const protectedDescId = `site-type-protected-${siteType.id}`;
                const protectedReason = t_siteTypes("badges.systemTitle", {
                  codes: protectedCodesLabel,
                });
                const isEditing = editingId === siteType.id;
                return (
                  <TableRow key={siteType.id}>
                    <TableCell className="align-top font-medium">
                      <div className="space-y-1">
                        <span className="inline-flex items-center gap-2">
                          {siteType.code}
                          {protectedCode ? (
                            <Badge
                              variant="secondary"
                              title={protectedReason}
                            >
                              {t_siteTypes("badges.system")}
                            </Badge>
                          ) : null}
                        </span>
                        <p className="text-sm text-muted-foreground">
                          {siteTypeLabel(siteType, locale)}
                        </p>
                        {protectedCode ? (
                          <span id={protectedDescId} className="sr-only">
                            {protectedReason}
                          </span>
                        ) : null}
                      </div>
                      {isEditing && editForm ? (
                        <div className="mt-4 space-y-3 max-w-md">
                          <div className="space-y-2">
                            <Label htmlFor={`edit-label-en-${siteType.id}`}>
                              {t_siteTypes("form.labelEn")}
                            </Label>
                            <Input
                              id={`edit-label-en-${siteType.id}`}
                              value={editForm.label_en}
                              onChange={(e) =>
                                setEditForm({
                                  ...editForm,
                                  label_en: e.target.value,
                                })
                              }
                              maxLength={SITE_TYPE_LABEL_MAX_LENGTH}
                              disabled={submitting}
                            />
                          </div>
                          <div className="space-y-2">
                            <Label htmlFor={`edit-label-fr-${siteType.id}`}>
                              {t_siteTypes("form.labelFr")}
                            </Label>
                            <Input
                              id={`edit-label-fr-${siteType.id}`}
                              value={editForm.label_fr}
                              onChange={(e) =>
                                setEditForm({
                                  ...editForm,
                                  label_fr: e.target.value,
                                })
                              }
                              maxLength={SITE_TYPE_LABEL_MAX_LENGTH}
                              disabled={submitting}
                            />
                          </div>
                          <SiteTypeAttrCheckboxes
                            idPrefix={`edit-${siteType.id}`}
                            value={editForm}
                            disabled={submitting || protectedCode}
                            labels={attrLabels}
                            onChange={setEditForm}
                          />
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell className="align-top">
                      <div className="flex flex-wrap gap-1.5">
                        {siteType.is_lodging ? (
                          <Badge variant="outline">
                            {t_siteTypes("badges.lodging")}
                          </Badge>
                        ) : (
                          <Badge variant="outline">
                            {t_siteTypes("badges.camping")}
                          </Badge>
                        )}
                        {siteType.requires_max_rig ? (
                          <Badge variant="outline">
                            {t_siteTypes("badges.requiresMaxRig")}
                          </Badge>
                        ) : null}
                        {siteType.allows_driveway ? (
                          <Badge variant="outline">
                            {t_siteTypes("badges.allowsDriveway")}
                          </Badge>
                        ) : null}
                        {siteType.guest_filterable ? (
                          <Badge variant="outline">
                            {t_siteTypes("badges.guestFilterable")}
                          </Badge>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="align-top text-right">
                      <div className="inline-flex flex-col items-end gap-2">
                        {isEditing ? (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              disabled={submitting}
                              onClick={() => handleUpdate(siteType.id)}
                            >
                              {tc("save")}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={submitting}
                              onClick={() => {
                                setEditingId(null);
                                setEditForm(null);
                              }}
                            >
                              {tc("cancel")}
                            </Button>
                          </>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={submitting}
                            onClick={() => {
                              setEditingId(siteType.id);
                              setEditForm(attrsFromSiteType(siteType));
                              setError(null);
                            }}
                          >
                            {tc("edit")}
                          </Button>
                        )}
                        <DeleteButtonWithConfirmation
                          title={t_siteTypes("actions.deleteSiteTypeTitle")}
                          description={t_siteTypes(
                            "actions.confirmSiteTypeDeletion",
                            {
                              code: siteType.code,
                            },
                          )}
                          onConfirm={() => handleDelete(siteType.id)}
                          disabled={submitting || protectedCode}
                          ariaDescribedBy={
                            protectedCode ? protectedDescId : undefined
                          }
                        ></DeleteButtonWithConfirmation>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
