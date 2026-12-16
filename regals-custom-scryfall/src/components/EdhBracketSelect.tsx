import { brackets } from "@/utils/edhBracket";

export default function EdhBracketSelect({ value, onChange }: {
  value: number | null;
  onChange: (value: number | null) => void;
}) {
  return (
    <fieldset>
      <legend className="mb-2 text-sm font-medium">EDH bracket (optional)</legend>
      <div className="flex flex-wrap gap-2">
        {[...brackets, null].map(bracket => (
          <button
            key={bracket ?? "unmarked"}
            type="button"
            aria-pressed={value === bracket}
            onClick={() => onChange(bracket)}
            className={`h-10 ${bracket === null
              ? "rounded border px-3 text-sm"
              : "w-10 rounded-full border-2 font-semibold"
            } ${value === bracket
              ? "border-indigo-600 bg-indigo-50 ring-2 ring-indigo-300"
              : "border-gray-300 hover:bg-gray-100"
            }`}
          >
            {bracket ?? "Unmarked"}
          </button>
        ))}
      </div>
    </fieldset>
  );
}
