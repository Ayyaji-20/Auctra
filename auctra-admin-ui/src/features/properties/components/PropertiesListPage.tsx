import {
  parsePropertyCatalogueParams,
  toPropertySearch,
  nextPropertyPageHref,
  previousPropertyPageHref,
  type PropertyCatalogueTab,
} from "@/features/catalogue/lib/params";
import { workflowPropertyRow } from "@/features/catalogue/lib/workflow";
import { CatalogueWorkflowPage } from "@/features/catalogue/components/CatalogueWorkflowPage";
import { PropertiesTable } from "@/features/properties/components/PropertiesTable";
import { PropertiesToolbar } from "@/features/properties/components/PropertiesToolbar";
import { PropertiesMobileControls } from "@/features/properties/components/PropertiesMobileControls";

export function PropertiesListPage({
  raw,
}: {
  raw: Record<string, string | string[] | undefined>;
}) {
  const params = parsePropertyCatalogueParams(raw);
  const href = toPropertySearch(params);
  return (
    <CatalogueWorkflowPage
      section="properties"
      params={params}
      hasFilters={Boolean(
        params.q || params.city || params.bankName || params.propertyType,
      )}
      noun={{ one: "property", many: "properties" }}
      tabHref={(tab) =>
        toPropertySearch({
          ...params,
          tab: tab as PropertyCatalogueTab,
          cursor: "",
          cursorTrail: [],
        })
      }
      prevHref={previousPropertyPageHref(params)}
      nextHref={(cursor) => nextPropertyPageHref(params, cursor)}
      toolbar={(facets) => (
        <PropertiesToolbar
          params={params}
          cities={facets.cities}
          banks={facets.banks}
          propertyTypes={facets.propertyTypes}
        />
      )}
      mobileControls={(facets, total) => (
        <PropertiesMobileControls
          params={params}
          total={total}
          cities={facets.cities}
          banks={facets.banks}
          propertyTypes={facets.propertyTypes}
        />
      )}
      table={(items) => (
        <PropertiesTable
          items={items.map((item) => workflowPropertyRow(item, href))}
        />
      )}
    />
  );
}
