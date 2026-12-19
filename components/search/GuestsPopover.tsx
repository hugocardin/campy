"use client";

import SearchPopover from "@/components/search/SearchPopover";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { GUEST_COUNT_MAX } from "@/lib/guest-count";
import {
  SEARCH_ADULTS_MIN,
  SEARCH_CHILD_AGE_DEFAULT,
  SEARCH_CHILD_AGE_MAX,
  SEARCH_CHILDREN_MAX,
  SEARCH_PETS_MAX,
  normalizeSearchParty,
  partyPeopleCount,
  type SearchParty,
} from "@/lib/search-party";
import { useTranslations } from "next-intl";

type Props = {
  party: SearchParty;
  disabled?: boolean;
  onChange: (party: SearchParty) => void;
};

function Stepper({
  label,
  hint,
  value,
  min,
  max,
  disabled,
  onChange,
}: {
  label: string;
  hint: string;
  value: number;
  min: number;
  max: number;
  disabled?: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-2">
      <div>
        <p className="text-sm font-medium">{label}</p>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="h-8 w-8 rounded-full"
          disabled={disabled || value <= min}
          aria-label={`${label} −`}
          onClick={() => onChange(value - 1)}
        >
          −
        </Button>
        <span className="w-5 text-center text-sm tabular-nums">{value}</span>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="h-8 w-8 rounded-full"
          disabled={disabled || value >= max}
          aria-label={`${label} +`}
          onClick={() => onChange(value + 1)}
        >
          +
        </Button>
      </div>
    </div>
  );
}

export default function GuestsPopover({ party, disabled, onChange }: Props) {
  const t = useTranslations("search.controls");
  const people = partyPeopleCount(party);
  const summary = t("guestsSummary", {
    guests: people,
    pets: party.pets,
  });

  function commit(next: SearchParty) {
    onChange(normalizeSearchParty(next));
  }

  return (
    <SearchPopover
      label={t("guestsLabel")}
      value={summary}
      disabled={disabled}
      panelClassName="w-80"
      align="right"
    >
      <Stepper
        label={t("adultsLabel")}
        hint={t("adultsHint")}
        value={party.adults}
        min={SEARCH_ADULTS_MIN}
        max={GUEST_COUNT_MAX - party.childAges.length}
        disabled={disabled}
        onChange={(adults) => commit({ ...party, adults })}
      />
      <Stepper
        label={t("childrenLabel")}
        hint={t("childrenHint")}
        value={party.childAges.length}
        min={0}
        max={Math.min(SEARCH_CHILDREN_MAX, GUEST_COUNT_MAX - party.adults)}
        disabled={disabled}
        onChange={(count) => {
          const childAges = party.childAges.slice(0, count);
          while (childAges.length < count) {
            childAges.push(SEARCH_CHILD_AGE_DEFAULT);
          }
          commit({ ...party, childAges });
        }}
      />
      {party.childAges.length > 0 ? (
        <div className="space-y-2 border-t border-border pt-3">
          <p className="text-sm font-medium">{t("childAgesLabel")}</p>
          <p className="text-xs text-muted-foreground">{t("childAgesHint")}</p>
          <div className="grid grid-cols-2 gap-2">
            {party.childAges.map((age, index) => (
              <label key={index} className="space-y-1 text-xs text-muted-foreground">
                {t("childAgeLabel", { n: index + 1 })}
                <Select
                  value={String(age)}
                  disabled={disabled}
                  onValueChange={(value) => {
                    const childAges = [...party.childAges];
                    childAges[index] = Number(value);
                    commit({ ...party, childAges });
                  }}
                >
                  <SelectTrigger aria-label={t("childAgeLabel", { n: index + 1 })}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="0">{t("childAgeUnder1")}</SelectItem>
                    {Array.from({ length: SEARCH_CHILD_AGE_MAX }, (_, i) => i + 1).map(
                      (years) => (
                        <SelectItem key={years} value={String(years)}>
                          {t("childAgeYears", { years })}
                        </SelectItem>
                      ),
                    )}
                  </SelectContent>
                </Select>
              </label>
            ))}
          </div>
        </div>
      ) : null}
      <Stepper
        label={t("petsLabel")}
        hint={t("petsHint")}
        value={party.pets}
        min={0}
        max={SEARCH_PETS_MAX}
        disabled={disabled}
        onChange={(pets) => commit({ ...party, pets })}
      />
      <div className="mt-2 flex items-center justify-between border-t border-border pt-3">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          onClick={() =>
            commit({ adults: 2, childAges: [], pets: 0 })
          }
        >
          {t("guestsClear")}
        </Button>
      </div>
    </SearchPopover>
  );
}
