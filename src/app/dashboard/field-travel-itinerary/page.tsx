"use client";

import { useEffect, useState, useCallback, useRef, useMemo } from "react";
import { toast } from "sonner";
import {
  Loader2,
  Plus,
  Trash2,
  Eye,
  FileX,
  Pencil,
  ArrowUpDown,
  Send,
  CheckCircle2,
  X,
  ReceiptText,
} from "lucide-react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { LocationSearchableSelect } from "@/components/ui/location-searchable-select";
import { LocationPickerDialog } from "@/components/location-picker-dialog";
import {
  deriveLocationStatus,
  type LocationAddress,
  type LocationStatus,
} from "@/types/locationAddress";
import { DatePicker } from "@/components/ui/date-picker";
import { DateRangePicker } from "@/components/ui/date-range-picker";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ConfirmDeleteDialog } from "@/components/ui/confirm-delete-dialog";
import { ConfirmSubmitDialog } from "@/components/ui/confirm-submit-dialog";
import { format } from "date-fns";
import FTIPreviewModal from "@/components/fti-preview-modal";
import FTIPrintDocument from "@/components/fti-print-document";
import type { DraftItinerary } from "@/components/fti-print-document";
import LiquidationPreviewModal from "@/components/liquidation-preview-modal";
import LiquidationPrintDocument, {
  type LiquidationFtiComparison,
} from "@/components/liquidation-print-document";
import { EntityTable } from "@/components/ui/entity-table";
import ftiService from "@/lib/services/fti.service";
import { userApproverService } from "@/lib/services/userApprover.service";
import { userService } from "@/lib/services/user.service";
import { miscellaneousService } from "@/lib/services/miscellaneous.service";
import type { UserApprover } from "@/types/userApprover";
import type { LiquidationFull } from "@/types/liquidation";

import {
  FTIRequestSummary,
  FTIRequestFull,
  isEditableStatus,
  canWithdrawStatus,
  computeFuelCost,
  computeDetailTotal,
  getReturnApprovedBlockReason,
  isSelfApprovedFTI,
} from "@/types/fti";
import { ColumnDef } from "@tanstack/react-table";

// ──────────────────────────────────────────────
// Types
// ──────────────────────────────────────────────

interface ExpresswaySegment {
  id: string;
  group: string;
  entry: string;
  exit: string;
  tollFee: number;
}

interface Destination {
  id: string;
  name: string;
  address?: string;
  segments: ExpresswaySegment[];
  distanceKm?: number;
}

interface MiscExpenseEntry {
  id: string;
  code: string;
  amount: string;
}

interface FormData {
  ftiRef: string;
  technician: string;
  date: string;
  origin: string;
  itinerary: string;
  description: string;
  miscellaneousExpenses: MiscExpenseEntry[];
  fuelPrice: string;
}

interface LocationItem {
  companyName: string;
  address: string;
  locationId?: string;
  latitude?: number;
  longitude?: number;
  /** Derived readiness; informational only — FTI does not filter on it. */
  status?: LocationStatus;
}

interface ExpresswayGroup {
  name: string;
  gates: string[];
}

interface FormInfo {
  technicians: string[];
  miscellaneous: string[];
  miscellaneousFull: { code: string; description: string }[];
  tollGates: string[];
  locations: LocationItem[];
  expresswayGroups: ExpresswayGroup[];
  currentUserFullName: string;
  currentUserUsername: string;
  currentUserId: string;
  isAdmin: boolean;
  users: { userId: string; fullName: string }[];
  ftiRef: string;
  kmPerLiter: number;
  fuelPrice: number | null;
}

function locationKey(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

const STATUS_OPTIONS = [
  "ALL",
  "DRAFT",
  "SENT",
  "APPROVED",
  "REQUESTED_FOR_CHANGE",
  "REJECTED",
] as const;

function statusBadgeClass(status: string): string {
  switch (status.toUpperCase()) {
    case "APPROVED":
      return "bg-tint-green text-tint-green-foreground";
    case "REQUESTED_FOR_CHANGE":
      return "bg-tint-amber text-warning";
    case "REJECTED":
      return "bg-destructive/10 text-destructive";
    case "SENT":
      return "bg-tint-blue text-primary";
    case "SAVED":
    case "DRAFT":
    default:
      return "bg-muted text-foreground";
  }
}

function formatCurrency(amount: number): string {
  return `₱${amount.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

// ── localStorage keys ─────────────────────────
const LS_BATCH_ITEMS = "fti_draft_items";
const LS_ACTIVE_REF = "fti_active_ref";

type ViewMode = "list" | "create" | "edit" | "view";

// ──────────────────────────────────────────────
// Component
// ──────────────────────────────────────────────

export default function FieldTravelItineraryPage() {
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [ftiRequests, setFtiRequests] = useState<FTIRequestSummary[]>([]);
  const [formInfo, setFormInfo] = useState<FormInfo | null>(null);
  const [selectedDate, setSelectedDate] = useState<Date>(new Date());
  const [formData, setFormData] = useState<FormData>({
    ftiRef: "",
    technician: "",
    date: format(new Date(), "yyyy-MM-dd"),
    origin: "AERICH INNOVATION CORP.",
    itinerary: "",
    description: "",
    miscellaneousExpenses: [],
    fuelPrice: "",
  });
  const [destinations, setDestinations] = useState<Destination[]>([]);
  const [isCalculating, setIsCalculating] = useState(false);
  const [totalKm, setTotalKm] = useState<number | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPayloadRef = useRef<string>("");
  const addressMapRef = useRef<Record<string, string>>({});
  const coordsMapRef = useRef<Record<string, { lat: number; lng: number }>>({});

  // ── Batch state ──────────────────────────────
  const [isMiscOnly, setIsMiscOnly] = useState(false);
  const [batchItems, setBatchItems] = useState<DraftItinerary[]>([]);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [downloadingImage, setDownloadingImage] = useState(false);
  const [sharingImage, setSharingImage] = useState(false);
  const [batchSubmitting, setBatchSubmitting] = useState(false);
  const [confirmSubmitOpen, setConfirmSubmitOpen] = useState(false);
  const [pullBackTarget, setPullBackTarget] = useState<FTIRequestSummary | null>(null);
  const [reopenTarget, setReopenTarget] = useState<FTIRequestSummary | null>(null);
  const [submittedFtiRef, setSubmittedFtiRef] = useState<string | null>(null);
  const [savingRow, setSavingRow] = useState(false);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);

  // ── View mode & list state ───────────────────
  const [viewMode, setViewMode] = useState<ViewMode>("list");
  const [listLoading, setListLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [userFilter, setUserFilter] = useState<string>("ALL");
  const [dateRange, setDateRange] = useState<{ from?: Date; to?: Date }>({});
  const [deleteTarget, setDeleteTarget] = useState<FTIRequestSummary | null>(
    null,
  );
  const [viewRequest, setViewRequest] = useState<FTIRequestFull | null>(null);
  const [viewModalOpen, setViewModalOpen] = useState(false);
  const [currentStatus, setCurrentStatus] = useState("SAVED");
  const [requestDateCreated, setRequestDateCreated] = useState("");
  const [approvalInProgress, setApprovalInProgress] = useState(false);
  const [approvers, setApprovers] = useState<UserApprover[]>([]);
  const [approvedBy, setApprovedBy] = useState("");
  const [approvedBySignatureUrl, setApprovedBySignatureUrl] = useState("");
  const [locationPickerOpen, setLocationPickerOpen] = useState(false);

  // ── Liquidation preview state ──
  const [liquidationsSummary, setLiquidationsSummary] = useState<
    Record<
      string,
      { liquidationId: string; status: string; userId: string } | null
    >
  >({});
  const [liquidationPreview, setLiquidationPreview] =
    useState<LiquidationFull | null>(null);
  const [liquidationPreviewOpen, setLiquidationPreviewOpen] = useState(false);
  const [liquidationFtiComparison, setLiquidationFtiComparison] =
    useState<LiquidationFtiComparison | null>(null);
  const [miscLookup, setMiscLookup] = useState<Map<string, string>>(new Map());
  const [liquidationDownloadingPdf, setLiquidationDownloadingPdf] =
    useState(false);
  const [liquidationDownloadingImage, setLiquidationDownloadingImage] =
    useState(false);

  const canViewListItem = (item: FTIRequestSummary): boolean => {
    if (formInfo?.isAdmin) return true;
    const currentUserId = formInfo?.currentUserId;
    if (!currentUserId) return false;
    if (item.userId === currentUserId) return true;
    if (item.approvedByUserId === currentUserId) return true;
    return approvers.some(
      (m) =>
        m.approverUserId === currentUserId && m.requesterUserId === item.userId,
    );
  };

  const loadFTIRequests = useCallback(async () => {
    try {
      setListLoading(true);

      const [requests, approverList] = await Promise.all([
        ftiService.getRequests(),
        userApproverService.getAll().catch(() => []),
      ]);

      setFtiRequests(requests);
      setApprovers(approverList);
    } catch {
      toast.error("Failed to load FTI requests.");
    } finally {
      setListLoading(false);
    }
  }, [formInfo?.isAdmin]);

  const loadFormInfo = useCallback(async () => {
    try {
      const res = await fetch("/api/fti/info");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      const tollGates = data.tollMatrix?.gates || data.tollGates || [];
      setFormInfo({
        technicians: data.technicians || [],
        miscellaneous: data.miscellaneous || [],
        miscellaneousFull: data.miscellaneousFull || [],
        tollGates,
        locations: data.locations || [],
        expresswayGroups: data.expresswayGroups || [],
        currentUserFullName: data.currentUserFullName || "",
        currentUserUsername: data.currentUserUsername || "",
        currentUserId: data.currentUserId || "",
        isAdmin: data.isAdmin === true,
        users: data.users || [],
        ftiRef: data.ftiRef,
        kmPerLiter: data.kmPerLiter || 12,
        fuelPrice: typeof data.fuelPrice === "number" ? data.fuelPrice : null,
      });
      setFormData((current) => ({
        ...current,
        fuelPrice: typeof data.fuelPrice === "number" ? String(data.fuelPrice) : "",
      }));
      const map: Record<string, string> = {};
      const coordsMap: Record<string, { lat: number; lng: number }> = {};
      (data.locations || []).forEach((loc: LocationItem) => {
        map[locationKey(loc.companyName)] = loc.address || loc.companyName;
        if (
          typeof loc.latitude === "number" &&
          typeof loc.longitude === "number"
        ) {
          coordsMap[locationKey(loc.companyName)] = {
            lat: loc.latitude,
            lng: loc.longitude,
          };
        }
      });
      addressMapRef.current = map;
      coordsMapRef.current = coordsMap;
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to load form data",
      );
    }
  }, []);

  useEffect(() => {
    loadFormInfo();
  }, [loadFormInfo]);

  useEffect(() => {
    if (formInfo) {
      loadFTIRequests();
      setLoading(false);
    }
  }, [formInfo, loadFTIRequests]);

  useEffect(() => {
    if (ftiRequests.length === 0) return;
    const controlNos = ftiRequests.map((r) => r.controlNo);
    let cancelled = false;
    (async () => {
      try {
        const summaries =
          await ftiService.getLinkedLiquidationSummaries(controlNos);
        if (!cancelled) setLiquidationsSummary(summaries);
      } catch {
        // Non-critical
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ftiRequests]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const all = await miscellaneousService.getAll();
        if (!cancelled)
          setMiscLookup(new Map(all.map((m) => [m.code, m.description])));
      } catch {
        // Non-critical
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const calculateDistance = useCallback(
    async (origin: string, legs: Destination[]) => {
      if (debounceRef.current) clearTimeout(debounceRef.current);

      if (!origin || legs.length === 0) {
        setTotalKm(null);
        setDestinations((prev) =>
          prev.map((d) => ({ ...d, distanceKm: undefined })),
        );
        return;
      }

      debounceRef.current = setTimeout(async () => {
        setIsCalculating(true);
        const originAddress = addressMapRef.current[locationKey(origin)] || origin;
        const originCoords = coordsMapRef.current[locationKey(origin)];
        const payload = {
          origin: originCoords
            ? { lat: originCoords.lat, lng: originCoords.lng }
            : originAddress,
          legs: legs.map((l) => {
            const destCoords = coordsMapRef.current[locationKey(l.name)];
            return {
              destination: destCoords
                ? { lat: destCoords.lat, lng: destCoords.lng }
                : addressMapRef.current[locationKey(l.name)] || l.name,
            };
          }),
        };
        const payloadKey = JSON.stringify(payload);
        if (payloadKey === lastPayloadRef.current) {
          setIsCalculating(false);
          return;
        }
        lastPayloadRef.current = payloadKey;
        try {
          const res = await fetch("/api/calculate-distance", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          const result = await res.json();
          const responseData =
            result.status === "success" && result.data ? result.data : result;
          if (responseData && typeof responseData.totalKm === "number") {
            setTotalKm(responseData.totalKm);
            if (Array.isArray(responseData.legDistances)) {
              setDestinations((prev) =>
                prev.map((d, idx) => {
                  const leg = responseData.legDistances.find(
                    (l: { legIndex: number; distanceKm: number }) =>
                      l.legIndex === idx,
                  );
                  return { ...d, distanceKm: leg?.distanceKm ?? undefined };
                }),
              );
            }
          } else {
            setTotalKm(null);
            setDestinations((prev) =>
              prev.map((d) => ({ ...d, distanceKm: undefined })),
            );
          }
        } catch {
          setTotalKm(null);
          setDestinations((prev) =>
            prev.map((d) => ({ ...d, distanceKm: undefined })),
          );
        } finally {
          setIsCalculating(false);
        }
      }, 600);
    },
    [],
  );

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  const createEmptySegment = (): ExpresswaySegment => ({
    id: crypto.randomUUID?.() || Math.random().toString(36).slice(2),
    group: "",
    entry: "",
    exit: "",
    tollFee: 0,
  });

  const createEmptyDestination = (): Destination => ({
    id: crypto.randomUUID?.() || Math.random().toString(36).slice(2),
    name: "",
    segments: [],
    distanceKm: undefined,
  });

  const handleAddDestination = () => {
    setDestinations((prev) => [...prev, createEmptyDestination()]);
  };

  const handleRemoveDestination = (id: string) => {
    setDestinations((prev) => prev.filter((d) => d.id !== id));
  };

  const handleDestinationNameChange = (id: string, value: string) => {
    setDestinations((prev) => {
      if (value === formData.origin && prev.length === 2) {
        const otherDest = prev.find((d) => d.id !== id);
        if (otherDest && otherDest.segments.length > 0) {
          const mirroredSegments = [...otherDest.segments]
            .reverse()
            .map((seg) => ({
              id: crypto.randomUUID?.() || Math.random().toString(36).slice(2),
              group: seg.group,
              entry: seg.exit,
              exit: seg.entry,
              tollFee: seg.tollFee,
            }));
          return prev.map((d) =>
            d.id === id ? { ...d, name: value, segments: mirroredSegments } : d,
          );
        }
      }
      return prev.map((d) => (d.id === id ? { ...d, name: value } : d));
    });
  };

  const handleAddSegment = (destId: string) => {
    setDestinations((prev) =>
      prev.map((d) =>
        d.id === destId
          ? { ...d, segments: [...d.segments, createEmptySegment()] }
          : d,
      ),
    );
  };

  const handleRemoveSegment = (destId: string, segId: string) => {
    setDestinations((prev) =>
      prev.map((d) =>
        d.id === destId
          ? { ...d, segments: d.segments.filter((s) => s.id !== segId) }
          : d,
      ),
    );
  };

  const handleSegmentChange = (
    destId: string,
    segId: string,
    field: keyof ExpresswaySegment,
    value: string,
  ) => {
    setDestinations((prev) =>
      prev.map((d) =>
        d.id === destId
          ? {
              ...d,
              segments: d.segments.map((s) =>
                s.id === segId ? { ...s, [field]: value } : s,
              ),
            }
          : d,
      ),
    );
  };

  const handleSegmentTollLookup = useCallback(
    async (destId: string, segId: string, entry: string, exit: string) => {
      if (!entry || !exit) {
        setDestinations((prev) =>
          prev.map((d) =>
            d.id === destId
              ? {
                  ...d,
                  segments: d.segments.map((s) =>
                    s.id === segId ? { ...s, tollFee: 0 } : s,
                  ),
                }
              : d,
          ),
        );
        return;
      }
      try {
        const res = await fetch("/api/fti/lookup-toll", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ entry, exit }),
        });
        const data = await res.json();
        if (res.ok) {
          setDestinations((prev) =>
            prev.map((d) =>
              d.id === destId
                ? {
                    ...d,
                    segments: d.segments.map((s) =>
                      s.id === segId ? { ...s, tollFee: data.fee } : s,
                    ),
                  }
                : d,
            ),
          );
        }
      } catch {
        // silently fail
      }
    },
    [],
  );

  useEffect(() => {
    if (formData.origin && destinations.length > 0) {
      calculateDistance(formData.origin, destinations);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formData.origin, destinations]);

  const totalTollFee = destinations.reduce(
    (sum, d) => sum + d.segments.reduce((s, seg) => s + seg.tollFee, 0),
    0,
  );

  const handleLocationSaved = useCallback((loc: LocationAddress) => {
    setFormInfo((prev) => {
      if (!prev) return prev;
      const newLocation: LocationItem = {
        companyName: loc.locationName,
        address: loc.address,
        locationId: loc.locationId,
        latitude: loc.latitude,
        longitude: loc.longitude,
        status: deriveLocationStatus(loc),
      };
      const exists = prev.locations.some(
        (l) => l.companyName.toLowerCase() === loc.locationName.toLowerCase(),
      );
      const locations = exists
        ? prev.locations.map((l) =>
            l.companyName.toLowerCase() === loc.locationName.toLowerCase()
              ? newLocation
              : l,
          )
        : [...prev.locations, newLocation];
      addressMapRef.current[locationKey(loc.locationName)] = loc.address;
      if (
        typeof loc.latitude === "number" &&
        typeof loc.longitude === "number"
      ) {
        coordsMapRef.current[locationKey(loc.locationName)] = {
          lat: loc.latitude,
          lng: loc.longitude,
        };
      }
      return { ...prev, locations };
    });
    toast.success(`"${loc.locationName}" is now available in the list.`);
  }, []);

  const handleFieldChange = (field: keyof FormData, value: string) => {
    setFormData((prev) => {
      const updated = { ...prev, [field]: value };
      if (field === "itinerary" || field === "description") {
        updated[field] = value.toUpperCase();
      }
      return updated;
    });
  };

  const handleDateChange = (date: Date | undefined) => {
    if (date) {
      setSelectedDate(date);
      handleFieldChange("date", format(date, "yyyy-MM-dd"));
    }
  };

  const kmPerLiter = formInfo?.kmPerLiter ?? 12;

  // ── Add to batch ──────────────────────────────
  const handleAddToBatch = async () => {
    if (savingRow) {
      toast.info("Please wait — row is still being saved.");
      return;
    }
    if (!formData.date || !formData.itinerary) {
      toast.error("Please fill in required fields: Itinerary, Description");
      return;
    }
    if (!formData.description) {
      toast.error("Description is required.");
      return;
    }
    if (!isMiscOnly) {
      if (!formData.origin) {
        toast.error("Please select an origin.");
        return;
      }
      if (destinations.length === 0 || !destinations.some((d) => d.name)) {
        toast.error("Please add at least one destination with a name.");
        return;
      }
      if (isCalculating) {
        toast.error("Please wait — leg distance is still being calculated.");
        return;
      }
      if (!formData.fuelPrice || parseFloat(formData.fuelPrice) <= 0) {
        toast.error("Fuel Price is required.");
        return;
      }
      for (const dest of destinations) {
        if (typeof dest.distanceKm !== "number" || dest.distanceKm <= 0) {
          toast.error(`Leg distance is required for "${dest.name}".`);
          return;
        }
        if (dest.segments.length > 0) {
          const legToll = dest.segments.reduce(
            (s, seg) => s + (seg.tollFee || 0),
            0,
          );
          if (legToll <= 0) {
            toast.error(`Toll fee is required for leg "${dest.name}".`);
            return;
          }
        }
      }
      if (
        totalTollFee <= 0 &&
        destinations.some((d) => d.segments.length > 0)
      ) {
        toast.error(
          "Total toll fee is required before adding the itinerary row.",
        );
        return;
      }
    } else if (
      !formData.miscellaneousExpenses.some(
        (m) => m.code && parseFloat(m.amount) > 0,
      )
    ) {
      toast.error(
        "Please add at least one miscellaneous expense with an amount.",
      );
      return;
    }

    setSavingRow(true);
    try {
      const km = isMiscOnly ? 0 : (totalKm ?? 0);
      const tollFee = isMiscOnly ? 0 : totalTollFee;
      const miscExpenses = formData.miscellaneousExpenses
        .filter((m) => m.code && parseFloat(m.amount) > 0)
        .map((m) => ({
          code: m.code,
          description:
            formInfo?.miscellaneousFull.find((x) => x.code === m.code)
              ?.description || m.code,
          amount: parseFloat(m.amount) || 0,
        }));
      const miscAmount = miscExpenses.reduce((s, m) => s + m.amount, 0);
      const fuelPrice = isMiscOnly ? 0 : parseFloat(formData.fuelPrice) || 0;
      const fuelAmount = computeFuelCost(km, fuelPrice, kmPerLiter);
      const totalAmount = parseFloat(
        (fuelAmount + tollFee + miscAmount).toFixed(2),
      );

      const newItem: DraftItinerary = {
        id: crypto.randomUUID?.() || Math.random().toString(36).slice(2),
        date: formData.date,
        itinerary: formData.itinerary,
        description: formData.description,
        km: parseFloat(km.toFixed(2)),
        fuelPrice,
        tollFee,
        miscellaneous: miscExpenses.map((m) => m.code).join(", "),
        miscellaneousDescription: miscExpenses
          .map((m) => m.description)
          .join(", "),
        miscAmount,
        miscExpenses,
        fuelAmount,
        totalAmount,
        origin: formData.origin,
        originAddress: addressMapRef.current[locationKey(formData.origin)] || "",
        destinations: destinations.map((d) => ({
          id: d.id,
          name: d.name,
          address: addressMapRef.current[locationKey(d.name)] || "",
          distanceKm: d.distanceKm,
          segments: d.segments.map((s) => ({
            id: s.id,
            group: s.group,
            entry: s.entry,
            exit: s.exit,
            tollFee: s.tollFee,
          })),
        })),
      };

      const detailPayload = {
        date: newItem.date,
        itinerary: newItem.itinerary,
        description: newItem.description,
        km: newItem.km,
        fuelPrice: newItem.fuelPrice,
        tollFee: newItem.tollFee,
        expenses:
          newItem.miscExpenses && newItem.miscExpenses.length > 0
            ? newItem.miscExpenses.map((m) => ({
                miscCode: m.code,
                amount: m.amount,
              }))
            : [],
        legs: (newItem.destinations || []).map((dest, index) => ({
          originName:
            index === 0 ? newItem.origin : newItem.destinations[index - 1].name,
          originAddress:
            index === 0
              ? newItem.originAddress || ""
              : newItem.destinations[index - 1].address || "",
          destName: dest.name,
          destAddress: dest.address || "",
          tollFee: dest.segments.reduce((s, seg) => s + seg.tollFee, 0),
          distanceKm: dest.distanceKm || 0,
          segments: (dest.segments || []).map((seg) => ({
            group: seg.group,
            entry: seg.entry,
            exit: seg.exit,
            tollFee: seg.tollFee || 0,
          })),
        })),
      };

      let ref = formData.ftiRef;
      if (!ref) {
        const created = await ftiService.createRequest({
          userId: formInfo?.currentUserId,
        });
        ref = created.controlNo;
        setFormData((prev) => ({ ...prev, ftiRef: ref }));
        setCurrentStatus(created.status);
        setRequestDateCreated(created.dateCreated);
      }
      try {
        localStorage.setItem(LS_ACTIVE_REF, ref);
      } catch {}

      if (editingItemId) {
        try {
          await ftiService.updateDetail(
            ref,
            editingItemId,
            detailPayload,
            formInfo?.currentUserId,
          );
          newItem.id = editingItemId;
        } catch (err) {
          toast.error(
            err instanceof Error
              ? err.message
              : "Failed to update itinerary row.",
          );
          return;
        }
      } else {
        try {
          const saved = await ftiService.appendDetail(
            ref,
            detailPayload,
            formInfo?.currentUserId,
          );
          newItem.id = saved.detailId;
        } catch (err) {
          toast.error(
            err instanceof Error
              ? err.message
              : "Failed to save itinerary row.",
          );
          return;
        }
      }

      if (editingItemId) {
        setBatchItems((prev) =>
          [...prev]
            .map((item) => (item.id === editingItemId ? newItem : item))
            .sort((a, b) => (a.date || "").localeCompare(b.date || "")),
        );
        setEditingItemId(null);
        toast.success("Itinerary updated in batch.");
      } else {
        setBatchItems((prev) =>
          [...prev, newItem].sort((a, b) =>
            (a.date || "").localeCompare(b.date || ""),
          ),
        );
        toast.success("Itinerary added to list.");
      }

      setDestinations([]);
      setTotalKm(null);
      setFormData((prev) => ({
        ...prev,
        date: format(new Date(), "yyyy-MM-dd"),
        itinerary: "",
        description: "",
        miscellaneousExpenses: [],
      }));
      setSelectedDate(new Date());
    } finally {
      setSavingRow(false);
    }
  };

  const handleEditBatchItem = (item: DraftItinerary) => {
    lastPayloadRef.current = "";
    setFormData((prev) => ({
      ...prev,
      date: item.date,
      origin: item.origin || "AERICH INNOVATION CORP.",
      itinerary: item.itinerary,
      description: item.description,
      miscellaneousExpenses: (item.miscExpenses && item.miscExpenses.length > 0
        ? item.miscExpenses
        : item.miscellaneous
          ? [
              {
                code: item.miscellaneous,
                description: item.miscellaneousDescription,
                amount: item.miscAmount,
              },
            ]
          : []
      ).map((m) => ({
        id: crypto.randomUUID?.() || Math.random().toString(36).slice(2),
        code: m.code,
        amount: m.amount ? m.amount.toString() : "",
      })),
      fuelPrice: item.fuelPrice ? item.fuelPrice.toString() : "",
    }));
    if (item.date) {
      try {
        const parsedDate = new Date(item.date);
        if (!isNaN(parsedDate.getTime())) setSelectedDate(parsedDate);
      } catch {}
    }
    if (typeof item.km === "number" && !isNaN(item.km)) setTotalKm(item.km);
    if (Array.isArray(item.destinations) && item.destinations.length > 0) {
      setDestinations(
        item.destinations.map((d) => ({
          id:
            d.id ||
            crypto.randomUUID?.() ||
            Math.random().toString(36).slice(2),
          name: d.name,
          segments: Array.isArray(d.segments)
            ? d.segments.map((s) => ({
                id:
                  s.id ||
                  crypto.randomUUID?.() ||
                  Math.random().toString(36).slice(2),
                group: s.group,
                entry: s.entry,
                exit: s.exit,
                tollFee: s.tollFee || 0,
              }))
            : [],
          distanceKm: d.distanceKm,
        })),
      );
    } else {
      setDestinations([]);
    }
    const isMiscOnlyRow =
      item.km === 0 &&
      item.fuelPrice === 0 &&
      item.tollFee === 0 &&
      (!item.destinations || item.destinations.length === 0);
    setIsMiscOnly(isMiscOnlyRow);
    setEditingItemId(item.id);
    window.scrollTo({ top: 0, behavior: "smooth" });
    toast.info(
      "Editing itinerary. Update fields and click 'Update Row' to save.",
    );
  };

  const handleCancelEdit = () => {
    if (!editingItemId) return;
    const today = new Date();
    setSelectedDate(today);
    setFormData((prev) => ({
      ...prev,
      date: format(today, "yyyy-MM-dd"),
      itinerary: "",
      description: "",
      miscellaneousExpenses: [],
    }));
    setDestinations([]);
    setTotalKm(null);
    setEditingItemId(null);
    toast.info("Edit cancelled.");
  };

  const handleRemoveBatchItem = async (id: string) => {
    // The row leaves the list only once the server has deleted it; a hidden row
    // that still exists would be submitted with the request.
    try {
      await ftiService.deleteDetailRow(id);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to delete itinerary row.",
      );
      return;
    }
    setBatchItems((prev) => prev.filter((item) => item.id !== id));
    if (editingItemId === id) setEditingItemId(null);
    toast.success("Itinerary row deleted.");
  };

  const handleClearDraft = () => {
    setBatchItems([]);
    setEditingItemId(null);
    try {
      localStorage.removeItem(LS_BATCH_ITEMS);
      localStorage.removeItem(LS_ACTIVE_REF);
    } catch {}
    toast.success("Draft cleared.");
  };

  const handleDownloadPdf = async () => {
    setDownloadingPdf(true);
    try {
      const blob = await generatePdfBlob();
      const filename = `FTI_${formData.ftiRef}.pdf`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }, 1500);
      toast.success("PDF downloaded successfully.");
    } catch {
      toast.error("Failed to generate PDF.");
    } finally {
      setDownloadingPdf(false);
    }
  };

  const captureDocumentImage = async (): Promise<HTMLCanvasElement> => {
    const element =
      document.getElementById("fti-preview-content") ||
      document.getElementById("fti-print-content");
    if (!element) {
      throw new Error("FTI print document not found.");
    }
    const isMobile = typeof window !== "undefined" && window.innerWidth < 768;
    const html2canvas = (await import("html2canvas-pro")).default;
    return await html2canvas(element, {
      scale: isMobile ? 1 : 2,
      useCORS: true,
      backgroundColor: "#ffffff",
      windowWidth: 850,
      windowHeight: element.scrollHeight,
    });
  };

  const handleDownloadImage = async () => {
    setDownloadingImage(true);
    try {
      const canvas = await captureDocumentImage();
      const url = canvas.toDataURL("image/png");
      const filename = `FTI_${formData.ftiRef}.png`;
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        document.body.removeChild(a);
      }, 1000);
      toast.success("Image downloaded successfully.");
    } catch {
      toast.error("Failed to generate image.");
    } finally {
      setDownloadingImage(false);
    }
  };

  const handleShareImage = async () => {
    setSharingImage(true);
    try {
      const canvas = await captureDocumentImage();
      const blob: Blob | null = await new Promise((resolve) =>
        canvas.toBlob(resolve, "image/png"),
      );
      if (!blob) {
        throw new Error("Could not create image blob.");
      }
      const filename = `FTI_${formData.ftiRef}.png`;
      const file = new File([blob], filename, { type: "image/png" });
      if (typeof navigator !== "undefined" && navigator.share) {
        await navigator.share({
          files: [file],
          title: `FTI ${formData.ftiRef}`,
        });
        toast.success("Shared successfully.");
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
          document.body.removeChild(a);
          URL.revokeObjectURL(url);
        }, 1000);
        toast.success("Sharing not supported — image downloaded instead.");
      }
    } catch (err) {
      if (err instanceof Error && err.name !== "AbortError") {
        toast.error("Failed to share image.");
      }
    } finally {
      setSharingImage(false);
    }
  };

  const mapBatchToDetails = useCallback(() => {
    const sortedBatch = [...batchItems].sort((a, b) =>
      (a.date || "").localeCompare(b.date || ""),
    );
    return sortedBatch.map((item) => {
      const formSegments = item.destinations || [];
      return {
        date: item.date,
        itinerary: item.itinerary,
        description: item.description,
        km: item.km,
        fuelPrice: item.fuelPrice,
        tollFee: item.tollFee,
        expenses:
          item.miscExpenses && item.miscExpenses.length > 0
            ? item.miscExpenses.map((m) => ({
                miscCode: m.code,
                amount: m.amount,
              }))
            : item.miscellaneous
              ? [{ miscCode: item.miscellaneous, amount: item.miscAmount }]
              : [],
        legs: formSegments.map((dest, index) => ({
          originName: index === 0 ? item.origin : formSegments[index - 1].name,
          originAddress:
            index === 0
              ? item.originAddress || ""
              : formSegments[index - 1].address || "",
          destName: dest.name,
          destAddress: dest.address || "",
          tollFee: dest.segments.reduce((s, seg) => s + seg.tollFee, 0),
          distanceKm: dest.distanceKm || 0,
          segments: (dest.segments || []).map((seg) => ({
            group: seg.group,
            entry: seg.entry,
            exit: seg.exit,
            tollFee: seg.tollFee || 0,
          })),
        })),
      };
    });
  }, [batchItems]);

  const generatePdfBlob = async (): Promise<Blob> => {
    const html2canvas = (await import("html2canvas-pro")).default;
    const { jsPDF } = await import("jspdf");
    const element =
      document.getElementById("fti-preview-content") ||
      document.getElementById("fti-print-content");
    if (!element) {
      throw new Error("FTI print document not found.");
    }
    const isMobile = typeof window !== "undefined" && window.innerWidth < 768;
    const canvas = await html2canvas(element, {
      scale: isMobile ? 1 : 2,
      useCORS: true,
      backgroundColor: "#ffffff",
      windowWidth: 850,
      windowHeight: element.scrollHeight,
    });
    const pdf = new jsPDF({
      orientation: "portrait",
      unit: "in",
      format: "letter",
      compress: true,
    });
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const margin = 0.5;
    const imgWidth = pageWidth - margin * 2;
    const imgHeight = (canvas.height * imgWidth) / canvas.width;
    const totalPages = Math.ceil((imgHeight + margin * 2) / pageHeight);

    for (let page = 0; page < totalPages; page++) {
      if (page > 0) pdf.addPage();
      const srcY = page * (element.scrollHeight / totalPages);
      const sliceCanvas = document.createElement("canvas");
      sliceCanvas.width = canvas.width;
      sliceCanvas.height = Math.min(
        canvas.height - srcY * (canvas.height / element.scrollHeight),
        (canvas.height * (pageHeight - margin * 2)) / imgWidth,
      );
      const ctx = sliceCanvas.getContext("2d");
      if (!ctx) throw new Error("Canvas context unavailable");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, sliceCanvas.width, sliceCanvas.height);
      ctx.drawImage(
        canvas,
        0,
        srcY * (canvas.height / element.scrollHeight),
        sliceCanvas.width,
        sliceCanvas.height,
        0,
        0,
        sliceCanvas.width,
        sliceCanvas.height,
      );
      pdf.addImage(
        sliceCanvas.toDataURL("image/jpeg", 0.98),
        "JPEG",
        margin,
        margin,
        imgWidth,
        (sliceCanvas.height * imgWidth) / sliceCanvas.width,
      );
    }

    return pdf.output("blob");
  };

  const handleSaveRequest = async (submitStatus: "DRAFT" | "SENT") => {
    if (batchItems.length === 0) {
      toast.error("Add at least one itinerary row before saving.");
      return;
    }
    setBatchSubmitting(true);
    try {
      let ref = formData.ftiRef;
      if (!ref) {
        const created = await ftiService.createRequest();
        ref = created.controlNo;
        setFormData((prev) => ({ ...prev, ftiRef: ref }));
        setCurrentStatus(created.status);
        setRequestDateCreated(created.dateCreated);
      }
      await ftiService.updateRequest(ref, {
        status: submitStatus,
      });
      toast.success(
        submitStatus === "SENT"
          ? `FTI ${ref} sent successfully.`
          : `FTI ${ref} saved as draft.`,
      );
      setBatchItems([]);
      setEditingItemId(null);
      setPreviewOpen(false);
      setViewMode("list");
      await loadFTIRequests();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to save FTI request",
      );
    } finally {
      setBatchSubmitting(false);
    }
  };

  const handleSubmitRequest = async () => {
    if (batchItems.length === 0) {
      toast.error("Add at least one itinerary row before submitting.");
      return;
    }
    setBatchSubmitting(true);
    try {
      let ref = formData.ftiRef;
      if (!ref) {
        const created = await ftiService.createRequest();
        ref = created.controlNo;
        setFormData((prev) => ({ ...prev, ftiRef: ref }));
        setCurrentStatus(created.status);
        setRequestDateCreated(created.dateCreated);
      }
      await ftiService.updateRequest(ref, {
        status: "SENT",
      });
      toast.success(`FTI ${ref} submitted successfully.`);
      setSubmittedFtiRef(ref);
      setBatchItems([]);
      setEditingItemId(null);
      setPreviewOpen(false);
      setViewMode("list");
      await loadFTIRequests();
    } catch (err) {
      // The confirmation dialog stays open and shows this inline with a retry.
      throw err instanceof Error ? err : new Error("Failed to submit FTI request");
    } finally {
      setBatchSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    handleAddToBatch();
  };

  const loadRequestIntoForm = useCallback(
    (full: FTIRequestFull) => {
      setFormData((prev) => ({
        ...prev,
        ftiRef: full.controlNo,
        technician: full.userName,
        origin: "AERICH INNOVATION CORP.",
      }));
      setCurrentStatus(full.status);
      setRequestDateCreated(full.dateCreated);

      const loadedItems = full.details.map((det) => {
        const fuel =
          det.fuelSubTotal !== undefined
            ? det.fuelSubTotal
            : computeFuelCost(det.km, det.fuelPrice);
        const miscAmount = det.expenses.reduce((s, e) => s + e.amount, 0);
        const miscCodes = det.expenses.map((e) => e.miscCode).join(", ");
        const miscDescriptions = det.expenses
          .map(
            (e) =>
              formInfo?.miscellaneousFull.find((m) => m.code === e.miscCode)
                ?.description || e.miscCode,
          )
          .join(", ");
        const miscExpenses = det.expenses.map((e) => ({
          code: e.miscCode,
          description:
            formInfo?.miscellaneousFull.find((m) => m.code === e.miscCode)
              ?.description || e.miscCode,
          amount: e.amount,
        }));
        const firstLeg = det.legs?.[0];
        const originName = firstLeg?.originName || "AERICH INNOVATION CORP.";
        const originAddress = firstLeg?.originAddress || "";
        return {
          id: det.detailId,
          date: det.date,
          itinerary: det.itinerary,
          description: det.description,
          km: det.km,
          fuelPrice: det.fuelPrice,
          tollFee: det.tollFee,
          miscellaneous: miscCodes,
          miscellaneousDescription: miscDescriptions,
          miscAmount,
          miscExpenses,
          totalAmount: computeDetailTotal(det, det.expenses),
          fuelAmount: fuel,
          origin: originName,
          originAddress: originAddress,
          destinations:
            det.legs && det.legs.length > 0
              ? det.legs.map((leg) => ({
                  id: leg.legId,
                  name: leg.destName,
                  address: leg.destAddress,
                  distanceKm: leg.distanceKm,
                  segments: Array.isArray(leg.segments)
                    ? leg.segments.map((s) => ({
                        id: s.segmentId,
                        group: s.groupName,
                        entry: s.entryGate,
                        exit: s.exitGate,
                        tollFee: s.tollFee || 0,
                      }))
                    : [],
                }))
              : [],
        };
      });

      loadedItems.sort((a, b) => (a.date || "").localeCompare(b.date || ""));
      setBatchItems(loadedItems);
    },
    [formInfo?.miscellaneousFull],
  );

  const handleCreateNew = async () => {
    try {
      setFormData((prev) => ({
        ...prev,
        ftiRef: "",
        technician: formInfo?.currentUserFullName || "",
        origin: "AERICH INNOVATION CORP.",
      }));
      setCurrentStatus("DRAFT");
      setRequestDateCreated("");
      setEditingItemId(null);
      setBatchItems([]);
      setDestinations([]);
      setTotalKm(null);
      setIsMiscOnly(false);
      setSelectedDate(new Date());
      setViewMode("create");
    } catch {
      toast.error("Failed to start a new FTI request.");
    }
  };

  const handleViewItem = async (item: FTIRequestSummary) => {
    if (!canViewListItem(item)) {
      toast.error("You are not authorized to view this request.");
      return;
    }
    try {
      const full = await ftiService.getRequest(item.controlNo);
      setViewRequest(full);
      setApprovedBy(full.approvedByName || "");
      if (full.approvedBySignatureUrl) {
        setApprovedBySignatureUrl(full.approvedBySignatureUrl);
      } else if (full.approvedByName && full.approvedByUserId) {
        try {
          const users = await userService.getAllUsers();
          const approver = users.find(
            (u) => u.userId === full.approvedByUserId,
          );
          if (approver?.signature) {
            setApprovedBySignatureUrl(
              `/api/images/drive/${approver.signature}`,
            );
          } else {
            try {
              const sig = await userService.getSignatureByUsername(
                full.approvedByName,
              );
              if (sig?.imageUrl) {
                setApprovedBySignatureUrl(sig.imageUrl);
              }
            } catch {
              setApprovedBySignatureUrl("");
            }
          }
        } catch {
          setApprovedBySignatureUrl("");
        }
      } else {
        setApprovedBySignatureUrl("");
      }
      setViewModalOpen(true);
    } catch {
      toast.error("Failed to load FTI details.");
    }
  };

  const handleRegenerateFtiPdf = async () => {
    if (!viewRequest) return;
    setApprovalInProgress(true);
    try {
      await ftiService.regeneratePdf(viewRequest.controlNo, viewRequest.revision);
      setViewRequest(await ftiService.getRequest(viewRequest.controlNo));
      toast.success("PDF regeneration queued. It will update automatically.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to regenerate PDF.");
    } finally { setApprovalInProgress(false); }
  };

  const handleViewLiquidation = async (controlNo: string) => {
    const summary = liquidationsSummary[controlNo];
    if (!summary) return;
    try {
      const isAdmin = formInfo?.isAdmin;
      const userIdParam = isAdmin
        ? `&userId=${encodeURIComponent(summary.userId)}`
        : "";
      const resp = await fetch(
        `/api/liquidations?controlNo=${encodeURIComponent(controlNo)}${userIdParam}`,
      );
      const data = await resp.json();
      const full = data?.liquidations?.[0] as LiquidationFull | undefined;
      if (full) {
        if (!full.requesterName) {
          const ownerRequest = ftiRequests.find(
            (r) => r.controlNo === controlNo,
          );
          full.requesterName = ownerRequest?.userName || "";
        }
        setLiquidationPreview(full);
        setLiquidationPreviewOpen(true);
        // Build the FTI comparison totals (fuel / toll / misc) when the
        // liquidation is linked to an FTI so the printed document can show
        // an FTI row above the Subtotal row.
        if (full.controlNo) {
          try {
            const ftiFull = await ftiService.getRequest(full.controlNo);
            const miscTotals = new Map<string, number>();
            for (const detail of ftiFull.details || []) {
              for (const expense of detail.expenses || []) {
                miscTotals.set(
                  expense.miscCode,
                  (miscTotals.get(expense.miscCode) || 0) +
                    (expense.amount || 0),
                );
              }
            }
            setLiquidationFtiComparison({
              fuel: (ftiFull.details || []).reduce(
                (sum, detail) => sum + (detail.fuelSubTotal || 0),
                0,
              ),
              toll: (ftiFull.details || []).reduce(
                (sum, detail) => sum + (detail.tollFee || 0),
                0,
              ),
              misc: Array.from(miscTotals.entries()).map(([code, amount]) => ({
                code,
                amount,
              })),
            });
          } catch {
            setLiquidationFtiComparison(null);
          }
        } else {
          setLiquidationFtiComparison(null);
        }
      } else {
        toast.error("Liquidation not found.");
      }
    } catch {
      toast.error("Failed to load liquidation details.");
    }
  };

  const handleApprovalAction = async (
    action: "approve" | "request_change" | "reject",
    comment: string,
  ) => {
    if (!viewRequest) return;
    if (action === "request_change" && !comment.trim()) {
      toast.error("Please enter a comment for the requester.");
      return;
    }
    setApprovalInProgress(true);
    try {
      await ftiService.approveAction(viewRequest.controlNo, action, comment.trim(), viewRequest.revision);
      toast.success(action === "approve" ? "Request approved. Its PDF will update automatically." : action === "request_change" ? "Change requested." : "Request rejected.");
      setViewModalOpen(false);
      setApprovedBy("");
      setApprovedBySignatureUrl("");
      await loadFTIRequests();
    } catch (err) {
      const changed = (err as { response?: { data?: { code?: string } } })?.response?.data?.code === "FTI_CHANGED";
      if (changed) {
        try {
          const refreshed = await ftiService.getRequest(viewRequest.controlNo);
          setViewRequest(refreshed);
          setApprovedBy(refreshed.approvedByName || "");
          setApprovedBySignatureUrl(refreshed.approvedBySignatureUrl || "");
        } catch {
          setViewModalOpen(false);
          toast.error("Could not reload the changed FTI. Reopen it before approving.");
          return;
        }
      }
      toast.error(err instanceof Error ? err.message : "Failed to process approval.");
    } finally { setApprovalInProgress(false); }
  };

  const handleReturnApproved = async (comment: string) => {
    if (!viewRequest) return;
    setApprovalInProgress(true);
    try {
      await ftiService.returnApproved(viewRequest.controlNo, comment);
      toast.success(`${viewRequest.controlNo} was returned to the requester for changes.`);
      setViewModalOpen(false);
      setApprovedBy("");
      setApprovedBySignatureUrl("");
      await loadFTIRequests();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to return the FTI.");
      throw err;
    } finally { setApprovalInProgress(false); }
  };

  /** The assigned approver (not the requester) or an admin can return an approved FTI. */
  const canReturnApproved = (request: { status: string; userId: string; approvedByUserId?: string }) => {
    if (request.status.toUpperCase() !== "APPROVED") return false;
    if (formInfo?.isAdmin) return true;
    const currentUserId = formInfo?.currentUserId;
    if (!currentUserId || request.userId === currentUserId) return false;
    return request.approvedByUserId === currentUserId || approvers.some(
      (m) => m.approverUserId === currentUserId && m.requesterUserId === request.userId,
    );
  };

  const getLiquidationPrintElement = () =>
    document.getElementById("fti-liquidation-print-content");

  const generateLiquidationPdfBlob = async (): Promise<Blob> => {
    const element = getLiquidationPrintElement();
    if (!element) throw new Error("Liquidation document not found.");
    await new Promise((r) => setTimeout(r, 150));
    const html2canvas = (await import("html2canvas-pro")).default;
    const canvas = await html2canvas(element, {
      scale: 2,
      backgroundColor: "#ffffff",
    });
    const { jsPDF } = await import("jspdf");
    const imgData = canvas.toDataURL("image/png");
    const pdf = new jsPDF({
      orientation: "landscape",
      unit: "mm",
      format: "a4",
    });
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const imgWidth = pageWidth;
    const imgHeight = (canvas.height * imgWidth) / canvas.width;
    let position = 0;
    pdf.addImage(imgData, "PNG", 0, position, imgWidth, imgHeight);
    let heightLeft = imgHeight - pageHeight;
    while (heightLeft > 0) {
      position -= pageHeight;
      pdf.addPage();
      pdf.addImage(imgData, "PNG", 0, position, imgWidth, imgHeight);
      heightLeft -= pageHeight;
    }
    return pdf.output("blob");
  };

  const handleLiquidationDownloadPdf = async () => {
    setLiquidationDownloadingPdf(true);
    try {
      const blob = await generateLiquidationPdfBlob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `LIQUIDATION_${liquidationPreview?.controlNo || "draft"}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast.success("Liquidation PDF downloaded.");
    } catch (error) {
      console.error("Liquidation PDF export failed:", error);
      toast.error("Failed to generate liquidation PDF.");
    } finally {
      setLiquidationDownloadingPdf(false);
    }
  };

  const handleLiquidationDownloadImage = async () => {
    setLiquidationDownloadingImage(true);
    try {
      const element = getLiquidationPrintElement();
      if (!element) throw new Error("Liquidation document not found.");
      await new Promise((r) => setTimeout(r, 150));
      const html2canvas = (await import("html2canvas-pro")).default;
      const canvas = await html2canvas(element, {
        scale: 2,
        backgroundColor: "#ffffff",
      });
      const url = canvas.toDataURL("image/png");
      const a = document.createElement("a");
      a.href = url;
      a.download = `LIQUIDATION_${liquidationPreview?.controlNo || "draft"}.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      toast.success("Liquidation image downloaded.");
    } catch (error) {
      console.error("Liquidation image export failed:", error);
      toast.error("Failed to generate liquidation image.");
    } finally {
      setLiquidationDownloadingImage(false);
    }
  };

  const handleEditListItem = async (item: FTIRequestSummary) => {
    if (!isEditableStatus(item.status)) {
      toast.error(`Cannot edit: status is ${item.status}.`);
      return;
    }
    try {
      const full = await ftiService.getRequest(item.controlNo);
      loadRequestIntoForm(full);
      setViewMode("edit");
    } catch {
      toast.error("Failed to load FTI for editing.");
    }
  };

  /** Returns a submitted request to draft and opens it for editing. */
  const confirmPullBack = async () => {
    if (!pullBackTarget) return;
    const full = await ftiService.withdrawRequest(pullBackTarget.controlNo);
    setPullBackTarget(null);
    loadRequestIntoForm(full);
    setViewMode("edit");
    toast.success(`${full.controlNo} is a draft again. Submit it when you finish editing.`);
    await loadFTIRequests();
  };

  /** Reopens the requester's own auto-approved FTI and opens it for editing. */
  const confirmReopen = async () => {
    if (!reopenTarget) return;
    const full = await ftiService.reopenSelfApproved(reopenTarget.controlNo);
    setReopenTarget(null);
    loadRequestIntoForm(full);
    setViewMode("edit");
    toast.success(`${full.controlNo} is open for editing. Submit it again when you finish, and it will be approved again.`);
    await loadFTIRequests();
  };

  /** Own auto-approved FTI that no liquidation uses yet. */
  const canReopenSelfApproved = (item: FTIRequestSummary) =>
    item.userId === formInfo?.currentUserId && isSelfApprovedFTI(item) && !liquidationsSummary[item.controlNo];

  const handleDeleteListItem = (item: FTIRequestSummary) => {
    if (!isEditableStatus(item.status)) {
      toast.error(`Cannot delete: status is ${item.status}.`);
      return;
    }
    setDeleteTarget(item);
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      await ftiService.deleteRequest(deleteTarget.controlNo);
      toast.success(`Deleted ${deleteTarget.controlNo}.`);
      setDeleteTarget(null);
      await loadFTIRequests();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to delete FTI request",
      );
    }
  };

  const handleBackToList = () => {
    setViewMode("list");
    setEditingItemId(null);
  };

  const filteredRequests = useMemo(() => {
    return ftiRequests.filter((r) => {
      if (
        statusFilter !== "ALL" &&
        r.status.toUpperCase() !== statusFilter.toUpperCase()
      ) {
        return false;
      }
      if (userFilter !== "ALL" && r.userId !== userFilter) {
        return false;
      }
      if (dateRange?.from || dateRange?.to) {
        const createdDate = r.dateCreated?.slice(0, 10) || "";
        if (!createdDate) return false;
        if (dateRange.from) {
          const from = format(dateRange.from, "yyyy-MM-dd");
          if (createdDate < from) return false;
        }
        if (dateRange.to) {
          const to = format(dateRange.to, "yyyy-MM-dd");
          if (createdDate > to) return false;
        }
      }
      return true;
    });
  }, [ftiRequests, statusFilter, userFilter, dateRange]);

  const columns = useMemo<ColumnDef<FTIRequestSummary>[]>(
    () => [
      {
        accessorKey: "controlNo",
        header: ({ column }) => (
          <Button
            variant="ghost"
            size="sm"
            className="-ml-3 h-8 font-semibold"
            onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}
          >
            Control No. <ArrowUpDown className="ml-1 h-3.5 w-3.5" />
          </Button>
        ),
        cell: ({ row }) => (
          <span className="font-mono text-primary font-medium">
            {row.original.controlNo}
          </span>
        ),
      },
      {
        accessorKey: "userName",
        header: "User",
      },
      {
        accessorKey: "dateCreated",
        header: "Date Created",
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => {
          const status = row.original.status;
          return <Badge className={statusBadgeClass(status)}>{status}</Badge>;
        },
      },
      {
        id: "ftiFileLink",
        header: "File Link",
        cell: ({ row }) => {
          const item = row.original;
          if (item.pdfStatus) return <span className="text-warning text-xs">{item.pdfStatus === "FAILED" ? "PDF retry pending" : "PDF updating"}</span>;
          const link = item.ftiFileLink;
          if (!link) {
            return <span className="text-muted-foreground">—</span>;
          }
          const isApproved = item.status.toUpperCase() === "APPROVED";
          if (!isApproved && !canViewListItem(item)) {
            return <span className="text-muted-foreground">—</span>;
          }
          return (
            <a
              href={link}
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary hover:underline font-medium"
            >
              Open PDF
            </a>
          );
        },
      },
      {
        id: "liquidation",
        header: "Liquidation",
        cell: ({ row }) => {
          const item = row.original;
          const summary = liquidationsSummary[item.controlNo];
          if (!summary) return <span className="text-muted-foreground">—</span>;
          const abbreviatedStatus =
            summary.status.toUpperCase() === "SUBMITTED"
              ? "Submitted"
              : summary.status.toUpperCase() === "APPROVED"
                ? "Approved"
                : summary.status.toUpperCase() === "REQUESTED_FOR_CHANGE"
                  ? "For Change"
                  : summary.status.toUpperCase() === "REJECTED"
                    ? "Rejected"
                    : summary.status;
          const canOpenLiquidation =
            formInfo?.isAdmin || formInfo?.currentUserId === summary.userId;
          return (
            <div className="flex items-center gap-2">
              <Badge className={statusBadgeClass(summary.status)}>
                {abbreviatedStatus}
              </Badge>
              {canOpenLiquidation && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8"
                  onClick={() => handleViewLiquidation(item.controlNo)}
                  title="View Liquidation"
                >
                  <ReceiptText className="h-4 w-4" />
                </Button>
              )}
            </div>
          );
        },
      },
      {
        accessorKey: "totalAmount",
        header: "Total Amount",
        cell: ({ row }) => (
          <span className="font-mono font-medium">
            {formatCurrency(row.original.totalAmount)}
          </span>
        ),
      },
      {
        id: "actions",
        header: "Actions",
        cell: ({ row }) => {
          const item = row.original;
          const editable = isEditableStatus(item.status);
          return (
            <div className="flex items-center gap-1">
              {canViewListItem(item) && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8"
                  onClick={() => handleViewItem(item)}
                  title="View"
                >
                  <Eye className="h-4 w-4" />
                </Button>
              )}
              {editable && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8"
                  onClick={() => handleEditListItem(item)}
                  title="Edit"
                >
                  <Pencil className="h-4 w-4" />
                </Button>
              )}
              {canReopenSelfApproved(item) && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8"
                  onClick={() => setReopenTarget(item)}
                  title="Edit"
                >
                  <Pencil className="h-4 w-4" />
                </Button>
              )}
              {canWithdrawStatus(item.status) && item.userId === formInfo?.currentUserId && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8"
                  onClick={() => setPullBackTarget(item)}
                  title="Edit"
                >
                  <Pencil className="h-4 w-4" />
                </Button>
              )}
              {editable && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-destructive"
                  onClick={() => handleDeleteListItem(item)}
                  title="Delete"
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              )}
            </div>
          );
        },
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [formInfo, approvers, liquidationsSummary],
  );

  const {
    miscellaneous,
    miscellaneousFull,
    tollGates,
    locations,
    expresswayGroups,
    currentUserFullName,
  } = formInfo || {
    miscellaneous: [],
    miscellaneousFull: [],
    tollGates: [],
    locations: [],
    expresswayGroups: [],
    currentUserFullName: "",
  };

  const locationOptions = locations.map((loc) => ({
      value: loc.companyName,
      label: loc.companyName,
    }));

  const getAddress = (locationName: string) => {
    const key = locationKey(locationName);
    const loc = locations.find((item) => locationKey(item.companyName) === key);
    return loc?.address || addressMapRef.current[key] || "";
  };

  const expresswayOptions = expresswayGroups.map((eg) => ({
    value: eg.name,
    label: eg.name,
  }));

  const getGatesForGroup = (groupName: string): string[] => {
    const group = expresswayGroups.find((eg) => eg.name === groupName);
    return group?.gates || [];
  };

  const miscOptions = (
    miscellaneousFull.length > 0
      ? miscellaneousFull
      : miscellaneous.map((c) => ({ code: c, description: c }))
  ).map((item) => ({
    value: item.code,
    label: item.description,
  }));

  const sortedBatchItems = useMemo(() => {
    return [...batchItems].sort((a, b) =>
      (a.date || "").localeCompare(b.date || ""),
    );
  }, [batchItems]);

  const batchTotalToll = sortedBatchItems.reduce((s, i) => s + i.tollFee, 0);
  const batchTotalFuel = sortedBatchItems.reduce(
    (s, i) => s + (i.fuelAmount ?? computeFuelCost(i.km, i.fuelPrice, kmPerLiter)),
    0,
  );
  const batchTotalMiscAmount = sortedBatchItems.reduce(
    (s, i) => s + i.miscAmount,
    0,
  );
  const batchGrandTotal = sortedBatchItems.reduce(
    (s, i) => s + i.totalAmount,
    0,
  );

  // ========== RENDER: LIST MODE ==========
  if (viewMode === "list") {
    if (submittedFtiRef) {
      return (
        <Card className="mx-auto max-w-2xl">
          <CardContent className="flex flex-col items-center gap-4 px-5 py-12 text-center">
            <CheckCircle2 className="h-16 w-16 text-success" />
            <h1 className="text-lg font-semibold">FTI Request Submitted</h1>
            <p className="text-muted-foreground">
              Your request was sent to your approver.
            </p>
            <p className="text-xs text-muted-foreground">
              Submitted by mistake? Use Edit on this request in the list, any time
              before it is approved.
            </p>
            <div className="w-full rounded-lg border bg-muted px-4 py-3 font-mono text-xs break-all sm:text-sm">
              FTI Control No: {submittedFtiRef}
            </div>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => { setSubmittedFtiRef(null); handleCreateNew(); }}>
                Start New
              </Button>
              <Button variant="ghost" onClick={() => setSubmittedFtiRef(null)}>
                Back to List
              </Button>
            </div>
          </CardContent>
        </Card>
      );
    }
    if (loading || listLoading) {
      return (
        <div className="flex items-center justify-center min-h-[60vh]">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
        </div>
      );
    }

    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          {formInfo?.isAdmin && (
            <Select value={userFilter} onValueChange={setUserFilter}>
              <SelectTrigger className="h-9 md:h-8 w-[180px]">
                <SelectValue placeholder="User" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All Users</SelectItem>
                {(formInfo.users || []).map((u) => (
                  <SelectItem key={u.userId} value={u.userId}>
                    {u.fullName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <DateRangePicker
            value={dateRange}
            onChange={(range) => setDateRange(range ?? {})}
          />
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="h-9 md:h-8 w-[160px]">
              <SelectValue placeholder="Status" />
            </SelectTrigger>
            <SelectContent>
              {STATUS_OPTIONS.map((s) => (
                <SelectItem key={s} value={s}>
                  {s === "ALL" ? "All Statuses" : s}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <EntityTable
          title="Field Technicians Itinerary"
          columns={columns}
          data={filteredRequests}
          loading={false}
          onCreateNew={handleCreateNew}
          mobileLayout={{ primary: ["controlNo", "userName", "status"], labels: { controlNo: "Control no.", userName: "Technician", dateCreated: "Created", status: "Status", totalAmount: "Total", actions: "Actions" } }}
        />

        <ConfirmDeleteDialog
          open={!!deleteTarget}
          title="Delete FTI Request"
          description={`Delete ${deleteTarget?.controlNo} and all associated itinerary and expense records? This cannot be undone.`}
          onConfirm={confirmDelete}
          onClose={() => setDeleteTarget(null)}
        />

        <ConfirmSubmitDialog
          open={!!pullBackTarget}
          title="Edit this submitted request?"
          description="It goes back to draft and leaves your approver's queue. Submit it again when you finish, or it will not be approved."
          summary={[{ label: "FTI control no.", value: pullBackTarget?.controlNo || "" }]}
          confirmLabel="Edit request"
          onConfirm={confirmPullBack}
          onClose={() => setPullBackTarget(null)}
        />

        <ConfirmSubmitDialog
          open={!!reopenTarget}
          title="Edit this auto-approved request?"
          description="It reopens for editing and is no longer approved until you submit it again. Submitting approves it again right away."
          summary={[{ label: "FTI control no.", value: reopenTarget?.controlNo || "" }]}
          confirmLabel="Edit request"
          onConfirm={confirmReopen}
          onClose={() => setReopenTarget(null)}
        />

        {/* View breakdown modal */}
        {viewRequest && (
          <FTIPreviewModal
            open={viewModalOpen}
            onOpenChange={setViewModalOpen}
            batchItems={[...viewRequest.details]
              .sort((a, b) => (a.date || "").localeCompare(b.date || ""))
              .map((det) => {
                const miscAmount = det.expenses.reduce(
                  (s, e) => s + e.amount,
                  0,
                );
                const miscExpenses = det.expenses.map((e) => ({
                  code: e.miscCode,
                  description:
                    formInfo?.miscellaneousFull.find(
                      (m) => m.code === e.miscCode,
                    )?.description || e.miscCode,
                  amount: e.amount,
                }));
                return {
                  id: det.detailId,
                  date: det.date,
                  itinerary: det.itinerary,
                  description: det.description,
                  km: det.km,
                  fuelPrice: det.fuelPrice,
                  tollFee: det.tollFee,
                  miscellaneous: det.expenses.map((e) => e.miscCode).join(", "),
                  miscellaneousDescription: det.expenses
                    .map(
                      (e) =>
                        formInfo?.miscellaneousFull.find(
                          (m) => m.code === e.miscCode,
                        )?.description || e.miscCode,
                    )
                    .join(", "),
                  miscExpenses,
                  miscAmount,
                  fuelAmount: det.fuelSubTotal,
                  totalAmount: computeDetailTotal(det, det.expenses),
                  origin: "AERICH INNOVATION CORP.",
                  destinations: [],
                };
              })}
            ftiRef={viewRequest.controlNo}
            technician={viewRequest.userName}
            fullName={viewRequest.userName}
            kmPerLiter={kmPerLiter}
            onDownloadPdf={handleDownloadPdf}
            downloadingPdf={downloadingPdf}
            onDownloadImage={handleDownloadImage}
            downloadingImage={downloadingImage}
            onShareImage={handleShareImage}
            sharingImage={sharingImage}
            readOnly
            approvalActions={
              ["SENT", "SUBMITTED"].includes(viewRequest.status.toUpperCase()) &&
              approvers.some(
                (m) =>
                  m.approverUserId === formInfo?.currentUserId &&
                  m.requesterUserId === viewRequest.userId,
              )
                ? {
                    onApprove: (comment) =>
                      handleApprovalAction("approve", comment),
                    onRequestChange: (comment) =>
                      handleApprovalAction("request_change", comment),
                    onReject: (comment) =>
                      handleApprovalAction("reject", comment),
                    actionInProgress: approvalInProgress,
                  }
                : undefined
            }
            returnApproved={
              canReturnApproved(viewRequest)
                ? {
                    onReturn: handleReturnApproved,
                    blockedReason: getReturnApprovedBlockReason({
                      status: viewRequest.status,
                      hasLiquidation: !!liquidationsSummary[viewRequest.controlNo],
                    }),
                    inProgress: approvalInProgress,
                  }
                : undefined
            }
            approvalComment={viewRequest.approvalComment}
            approvalStatus={viewRequest.status}
            pdfStatus={viewRequest.pdfStatus}
            approvedBy={approvedBy}
            approvedBySignatureUrl={approvedBySignatureUrl}
            onRegeneratePdf={
              viewRequest.status.toUpperCase() === "APPROVED"
                ? handleRegenerateFtiPdf
                : undefined
            }
            regeneratingPdf={approvalInProgress}
          />
        )}
        {/* Liquidation preview modal */}
        {liquidationPreview && (
          <LiquidationPreviewModal
            open={liquidationPreviewOpen}
            onOpenChange={setLiquidationPreviewOpen}
            controlNo={liquidationPreview.controlNo}
            fullName={liquidationPreview.requesterName || ""}
            items={
              liquidationPreview.items?.map((item) => ({
                date: item.date,
                description: item.description,
                category: item.category,
                amount: item.amount,
                grossAmount: item.grossAmount,
                receiptImageUrl: item.receiptImageUrl || undefined,
              })) || []
            }
            categories={[...miscLookup.keys()]}
            miscLookup={miscLookup}
            advances={liquidationPreview.totalAmountRequested || 0}
            fti={liquidationFtiComparison}
            onDownloadPdf={handleLiquidationDownloadPdf}
            downloadingPdf={liquidationDownloadingPdf}
            onDownloadImage={handleLiquidationDownloadImage}
            downloadingImage={liquidationDownloadingImage}
            approvedBy={liquidationPreview.approvedByName}
            approvedBySignatureUrl={liquidationPreview.approvedBySignatureUrl}
          />
        )}
        {/* Off-screen printable liquidation document */}
        <div className="fixed -left-[9999px] top-0" aria-hidden="true">
          <LiquidationPrintDocument
            controlNo={liquidationPreview?.controlNo || ""}
            fullName={liquidationPreview?.requesterName || ""}
            items={
              liquidationPreview?.items?.map((item) => ({
                date: item.date,
                description: item.description,
                category: item.category,
                amount: item.amount,
                grossAmount: item.grossAmount,
                receiptImageUrl: item.receiptImageUrl || undefined,
              })) || []
            }
            categories={[...miscLookup.keys()]}
            miscLookup={miscLookup}
            advances={liquidationPreview?.totalAmountRequested || 0}
            fti={liquidationFtiComparison}
            id="fti-liquidation-print-content"
            approvedBy={liquidationPreview?.approvedByName}
            approvedBySignatureUrl={liquidationPreview?.approvedBySignatureUrl}
          />
        </div>
      </div>
    );
  }

  // ========== RENDER: CREATE / EDIT MODE ==========
  const isReadOnlyForm = !isEditableStatus(currentStatus);

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">
          {viewMode === "edit" ? "Edit FTI Request" : "Create FTI Request"}
        </h1>
        <Button variant="outline" onClick={handleBackToList}>
          Back to List
        </Button>
      </div>

      {viewMode === "edit" && (
        <Card>
          <CardContent className="pt-6">
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">
                  Control No.
                </Label>
                <p className="font-mono font-medium text-primary">
                  {formData.ftiRef}
                </p>
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">User</Label>
                <p className="font-medium">{formData.technician || "—"}</p>
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">
                  Date Created
                </Label>
                <p className="font-medium">{requestDateCreated || "—"}</p>
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Status</Label>
                <Badge className={statusBadgeClass(currentStatus)}>
                  {currentStatus}
                </Badge>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* ── Entry Form ──────────────────────── */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle>Itinerary & Travel Details</CardTitle>
            <CardDescription>
              {isMiscOnly
                ? "Request budget for miscellaneous expenses only — fuel and toll are skipped."
                : "Add itinerary rows with route details, toll fees, and miscellaneous expenses."}
            </CardDescription>
          </div>
          <div className="flex items-center gap-1 border rounded-lg p-1 bg-muted/40">
            <Button
              type="button"
              variant={isMiscOnly ? "ghost" : "default"}
              size="sm"
              className="h-8"
              disabled={isReadOnlyForm}
              onClick={() => setIsMiscOnly(false)}
            >
              Travel + Misc
            </Button>
            <Button
              type="button"
              variant={isMiscOnly ? "default" : "ghost"}
              size="sm"
              className="h-8"
              disabled={isReadOnlyForm}
              onClick={() => {
                setIsMiscOnly(true);
                setDestinations([]);
                setTotalKm(null);
              }}
            >
              Misc Only
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>
                  Date <span className="text-destructive">*</span>
                </Label>
                <DatePicker value={selectedDate} onChange={handleDateChange} />
              </div>
              {!isMiscOnly && (
                <div className="space-y-2">
                  <Label>
                    Fuel Price (₱/L) <span className="text-destructive">*</span>
                  </Label>
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    value={formData.fuelPrice}
                    readOnly
                    onChange={(e) =>
                      handleFieldChange("fuelPrice", e.target.value)
                    }
                    placeholder="0.00"
                  />
                  <p className="text-xs text-muted-foreground">Set by the After Sales Manager for all technicians.</p>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>
                  Itinerary <span className="text-destructive">*</span>
                </Label>
                <Input
                  value={formData.itinerary}
                  onChange={(e) =>
                    handleFieldChange("itinerary", e.target.value)
                  }
                  placeholder="e.g., ACE BALIWAG"
                  className="uppercase"
                />
              </div>
              <div className="space-y-2">
                <Label>
                  Description <span className="text-destructive">*</span>
                </Label>
                <Input
                  value={formData.description}
                  onChange={(e) =>
                    handleFieldChange("description", e.target.value)
                  }
                  placeholder="e.g., REBEDDING"
                  className="uppercase"
                />
              </div>
            </div>

            {!isMiscOnly && (
              <div className="space-y-4">
                <div className="space-y-1.5 w-full">
                  <Label>
                    Origin <span className="text-destructive">*</span>
                  </Label>
                  <LocationSearchableSelect
                    value={formData.origin}
                    onValueChange={(v) => handleFieldChange("origin", v)}
                    options={locationOptions}
                    placeholder="Select origin location"
                    searchPlaceholder="Search locations..."
                    onAddLocation={() => setLocationPickerOpen(true)}
                  />
                  <Input
                    value={getAddress(formData.origin)}
                    readOnly
                    disabled
                    className="bg-muted text-xs w-full"
                    placeholder="Origin address will appear here"
                  />
                </div>
              </div>
            )}

            {!isMiscOnly && (
              <div className="space-y-4">
                <Label className="text-base font-semibold">
                  Destinations & Expressway Segments
                </Label>
                {destinations.length === 0 && (
                  <p className="text-sm text-muted-foreground italic">
                    No destinations added yet.
                  </p>
                )}
                {destinations.length === 0 && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="w-full py-3 flex items-center justify-center gap-1.5 font-medium"
                    onClick={handleAddDestination}
                  >
                    <Plus className="h-4 w-4" /> Add Destination
                  </Button>
                )}
                {destinations.map((dest, index) => (
                  <div
                    key={dest.id}
                    className="border rounded-lg p-4 space-y-4 relative bg-card"
                  >
                    <div className="flex items-center justify-between border-b pb-2">
                      <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                        Segment #{index + 1}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6 text-destructive"
                        onClick={() => handleRemoveDestination(dest.id)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                    <div className="space-y-1.5 w-full">
                      <Label className="text-xs font-medium">
                        Destination Name{" "}
                        <span className="text-destructive">*</span>
                      </Label>
                      <LocationSearchableSelect
                        value={dest.name}
                        onValueChange={(v) =>
                          handleDestinationNameChange(dest.id, v)
                        }
                        options={locationOptions}
                        placeholder="Select destination location"
                        searchPlaceholder="Search locations..."
                        onAddLocation={() => setLocationPickerOpen(true)}
                      />
                      <Input
                        value={getAddress(dest.name)}
                        readOnly
                        disabled
                        className="bg-muted text-xs w-full"
                        placeholder="Destination address will appear here"
                      />
                    </div>
                    <div className="space-y-3 w-full">
                      {dest.segments.map((seg) => {
                        const gateOptions = getGatesForGroup(seg.group).map(
                          (g) => ({ value: g, label: g }),
                        );
                        return (
                          <div
                            key={seg.id}
                            className="border rounded-md p-3 space-y-2 w-full bg-muted/20"
                          >
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-semibold text-muted-foreground uppercase">
                                {seg.group || "Expressway"}
                              </span>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="h-5 w-5 text-destructive"
                                onClick={() =>
                                  handleRemoveSegment(dest.id, seg.id)
                                }
                              >
                                <Trash2 className="h-3 w-3" />
                              </Button>
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                              <div className="space-y-1">
                                <Label className="text-xs">Group</Label>
                                <SearchableSelect
                                  value={seg.group}
                                  onValueChange={(v) => {
                                    handleSegmentChange(
                                      dest.id,
                                      seg.id,
                                      "group",
                                      v,
                                    );
                                    handleSegmentChange(
                                      dest.id,
                                      seg.id,
                                      "entry",
                                      "",
                                    );
                                    handleSegmentChange(
                                      dest.id,
                                      seg.id,
                                      "exit",
                                      "",
                                    );
                                    handleSegmentTollLookup(
                                      dest.id,
                                      seg.id,
                                      "",
                                      "",
                                    );
                                  }}
                                  options={expresswayOptions}
                                  placeholder="Select expressway"
                                  searchPlaceholder="Search expressway..."
                                />
                              </div>
                              <div className="space-y-1">
                                <Label className="text-xs">Entry</Label>
                                <SearchableSelect
                                  value={seg.entry}
                                  onValueChange={(v) => {
                                    handleSegmentChange(
                                      dest.id,
                                      seg.id,
                                      "entry",
                                      v,
                                    );
                                    handleSegmentTollLookup(
                                      dest.id,
                                      seg.id,
                                      v,
                                      seg.exit,
                                    );
                                  }}
                                  options={gateOptions}
                                  placeholder="Select entry gate"
                                  searchPlaceholder="Search gates..."
                                  disabled={!seg.group}
                                />
                              </div>
                              <div className="space-y-1">
                                <Label className="text-xs">Exit</Label>
                                <SearchableSelect
                                  value={seg.exit}
                                  onValueChange={(v) => {
                                    handleSegmentChange(
                                      dest.id,
                                      seg.id,
                                      "exit",
                                      v,
                                    );
                                    handleSegmentTollLookup(
                                      dest.id,
                                      seg.id,
                                      seg.entry,
                                      v,
                                    );
                                  }}
                                  options={gateOptions}
                                  placeholder="Select exit gate"
                                  searchPlaceholder="Search gates..."
                                  disabled={!seg.group}
                                />
                              </div>
                            </div>
                            <div className="text-xs text-right text-muted-foreground pt-1">
                              Toll Fee:{" "}
                              <span className="font-mono font-medium text-foreground">
                                ₱{seg.tollFee.toFixed(2)}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                      {dest.segments.length < 5 && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-8 text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 -ml-1"
                          onClick={() => handleAddSegment(dest.id)}
                        >
                          <Plus className="h-4 w-4" /> Add Expressway Segment
                        </Button>
                      )}
                    </div>
                    {dest.distanceKm !== undefined && (
                      <p className="text-xs text-muted-foreground text-right border-t pt-2">
                        Leg distance:{" "}
                        <span className="font-medium text-foreground">
                          {dest.distanceKm} km
                        </span>
                      </p>
                    )}
                  </div>
                ))}
                {destinations.length > 0 && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="w-full py-3 flex items-center justify-center gap-1.5 font-medium"
                    onClick={handleAddDestination}
                  >
                    <Plus className="h-4 w-4" /> Add Destination
                  </Button>
                )}
              </div>
            )}

            {destinations.length > 0 && (
              <div className="border rounded-lg p-3 bg-muted/30 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">Total Toll Fee:</span>
                  <span className="text-lg font-bold font-mono">
                    ₱{totalTollFee.toFixed(2)}
                  </span>
                </div>
                <div className="flex items-center justify-between border-t pt-2">
                  <span className="text-sm font-medium">Total Distance:</span>
                  <span className="text-lg font-bold font-mono flex items-center gap-2">
                    {isCalculating ? (
                      <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                    ) : totalKm !== null ? (
                      <>{totalKm} km</>
                    ) : (
                      <span className="text-muted-foreground text-sm font-normal">
                        —
                      </span>
                    )}
                  </span>
                </div>
              </div>
            )}

            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <Label className="text-base font-semibold">
                  Miscellaneous Expenses
                </Label>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="h-8 text-xs flex items-center gap-1"
                  onClick={() =>
                    setFormData((prev) => ({
                      ...prev,
                      miscellaneousExpenses: [
                        ...prev.miscellaneousExpenses,
                        {
                          id:
                            crypto.randomUUID?.() ||
                            Math.random().toString(36).slice(2),
                          code: "",
                          amount: "",
                        },
                      ],
                    }))
                  }
                >
                  <Plus className="h-3.5 w-3.5" /> Add Miscellaneous
                </Button>
              </div>
              {formData.miscellaneousExpenses.length === 0 && (
                <p className="text-sm text-muted-foreground italic">
                  No miscellaneous expenses added.
                </p>
              )}
              {formData.miscellaneousExpenses.map((exp) => (
                <div
                  key={exp.id}
                  className="grid grid-cols-1 md:grid-cols-[1fr_140px_40px] gap-3 items-end"
                >
                  <div className="space-y-1.5">
                    <Label className="text-xs font-medium">Item</Label>
                    <SearchableSelect
                      value={exp.code}
                      onValueChange={(v) =>
                        setFormData((prev) => ({
                          ...prev,
                          miscellaneousExpenses: prev.miscellaneousExpenses.map(
                            (m) => (m.id === exp.id ? { ...m, code: v } : m),
                          ),
                        }))
                      }
                      options={miscOptions}
                      placeholder="Select miscellaneous item"
                      searchPlaceholder="Search..."
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs font-medium">Amount (₱)</Label>
                    <Input
                      type="number"
                      step="0.01"
                      min="0"
                      value={exp.amount}
                      onChange={(e) =>
                        setFormData((prev) => ({
                          ...prev,
                          miscellaneousExpenses: prev.miscellaneousExpenses.map(
                            (m) =>
                              m.id === exp.id
                                ? { ...m, amount: e.target.value }
                                : m,
                          ),
                        }))
                      }
                      placeholder="0.00"
                    />
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-9 md:h-8 w-9 text-destructive"
                    onClick={() =>
                      setFormData((prev) => ({
                        ...prev,
                        miscellaneousExpenses:
                          prev.miscellaneousExpenses.filter(
                            (m) => m.id !== exp.id,
                          ),
                      }))
                    }
                    title="Remove"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
              {formData.miscellaneousExpenses.length > 0 && (
                <p className="text-xs text-muted-foreground text-right">
                  Total Misc:{" "}
                  <span className="font-mono font-medium text-foreground">
                    ₱
                    {formData.miscellaneousExpenses
                      .reduce((s, m) => s + (parseFloat(m.amount) || 0), 0)
                      .toFixed(2)}
                  </span>
                </p>
              )}
            </div>

            <div className="flex justify-end gap-3 pt-4 border-t">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  const today = new Date();
                  setSelectedDate(today);
                  setFormData((prev) => ({
                    ...prev,
                    date: format(today, "yyyy-MM-dd"),
                    itinerary: "",
                    description: "",
                    miscellaneousExpenses: [],
                  }));
                  setDestinations([]);
                  setTotalKm(null);
                  setEditingItemId(null);
                }}
              >
                Reset Fields
              </Button>
              {editingItemId && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleCancelEdit}
                  className="text-destructive border-destructive/40 hover:bg-destructive/10"
                >
                  <X className="mr-1 h-4 w-4" /> Cancel Edit
                </Button>
              )}
              <Button type="submit" disabled={isReadOnlyForm || savingRow}>
                {savingRow ? (
                  <>
                    <Loader2 className="mr-1 h-4 w-4 animate-spin" />{" "}
                    {editingItemId ? "Updating..." : "Adding..."}
                  </>
                ) : editingItemId ? (
                  <>Update Row</>
                ) : (
                  <>
                    <Plus className="mr-1 h-4 w-4" />{" "}
                    {isMiscOnly ? "Add Misc-Only Row" : "Add Itinerary Row"}
                  </>
                )}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {/* Draft Batch Table */}
      {sortedBatchItems.length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="text-base">
                  Draft Batch — {sortedBatchItems.length} itinerary
                  {sortedBatchItems.length !== 1 ? "ies" : ""}
                </CardTitle>
                <CardDescription>
                  FTI Ref:{" "}
                  <span className="font-mono font-medium">
                    {formData.ftiRef}
                  </span>
                </CardDescription>
              </div>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  onClick={handleClearDraft}
                >
                  <FileX className="mr-1 h-4 w-4" /> Clear Draft
                </Button>
              </div>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b bg-muted/50">
                    <th className="px-3 py-2 text-left font-medium">Date</th>
                    <th className="px-3 py-2 text-left font-medium">
                      Itinerary
                    </th>
                    <th className="px-3 py-2 text-left font-medium">
                      Description
                    </th>
                    <th className="px-3 py-2 text-right font-medium">KM</th>
                    <th className="px-3 py-2 text-right font-medium">
                      Fuel Price
                    </th>
                    <th className="px-3 py-2 text-right font-medium">TOLL</th>
                    <th className="px-3 py-2 text-right font-medium">
                      Fuel Subtotal
                    </th>
                    <th className="px-3 py-2 text-left font-medium">Misc</th>
                    <th className="px-3 py-2 text-right font-medium">
                      Misc Amt
                    </th>
                    <th className="px-3 py-2 text-right font-medium">TOTAL</th>
                    <th className="px-3 py-2 text-center font-medium">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sortedBatchItems.map((item) => {
                    const expenses =
                      item.miscExpenses && item.miscExpenses.length > 0
                        ? item.miscExpenses
                        : item.miscellaneous
                          ? [
                              {
                                code: item.miscellaneous,
                                description: item.miscellaneousDescription,
                                amount: item.miscAmount,
                              },
                            ]
                          : [];
                    const rowCount = Math.max(1, expenses.length);
                    return Array.from({ length: rowCount }).map((_, idx) => {
                      const isMainRow = idx === 0;
                      const exp = expenses[idx];
                      return (
                        <tr
                          key={`${item.id}-${idx}`}
                          className="border-b hover:bg-muted/30"
                        >
                          <td className="px-3 py-2">
                            {isMainRow ? item.date : ""}
                          </td>
                          <td className="px-3 py-2 uppercase">
                            {isMainRow ? item.itinerary : ""}
                          </td>
                          <td className="px-3 py-2 uppercase">
                            {isMainRow ? item.description : ""}
                          </td>
                          <td className="px-3 py-2 text-right font-mono">
                            {isMainRow ? item.km.toFixed(2) : ""}
                          </td>
                          <td className="px-3 py-2 text-right font-mono">
                            {isMainRow ? item.fuelPrice.toFixed(2) : ""}
                          </td>
                          <td className="px-3 py-2 text-right font-mono">
                            {isMainRow ? item.tollFee.toFixed(2) : ""}
                          </td>
                          <td className="px-3 py-2 text-right font-mono">
                            {isMainRow
                              ? (item.fuelAmount ?? computeFuelCost(
                                  item.km,
                                  item.fuelPrice,
                                  kmPerLiter,
                                )).toFixed(2)
                              : ""}
                          </td>
                          <td className="px-3 py-2">
                            {exp ? (
                              <Badge
                                variant="secondary"
                                className="whitespace-nowrap"
                              >
                                {miscellaneousFull.find(
                                  (x) => x.code === exp.code,
                                )?.description ||
                                  exp.description ||
                                  exp.code}
                              </Badge>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className="px-3 py-2 text-right font-mono">
                            {exp ? exp.amount.toFixed(2) : ""}
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-bold">
                            {isMainRow ? item.totalAmount.toFixed(2) : ""}
                          </td>
                          <td className="px-3 py-2 text-center">
                            {isMainRow ? (
                              <div className="flex items-center justify-center gap-1">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  className="h-7 w-7"
                                  onClick={() => handleEditBatchItem(item)}
                                  title="Edit"
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  className="h-7 w-7 text-destructive"
                                  onClick={() => handleRemoveBatchItem(item.id)}
                                  title="Remove"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </Button>
                              </div>
                            ) : (
                              ""
                            )}
                          </td>
                        </tr>
                      );
                    });
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 font-semibold bg-muted/40">
                    <td colSpan={5} className="px-3 py-2 text-right">
                      GRAND TOTAL:
                    </td>
                    <td className="px-3 py-2 text-right font-mono">
                      {batchTotalToll.toFixed(2)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono">
                      {batchTotalFuel.toFixed(2)}
                    </td>
                    <td className="px-3 py-2" />
                    <td className="px-3 py-2 text-right font-mono">
                      {batchTotalMiscAmount.toFixed(2)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono">
                      {batchGrandTotal.toFixed(2)}
                    </td>
                    <td className="px-3 py-2" />
                  </tr>
                </tfoot>
              </table>
            </div>
          </CardContent>
          {!isReadOnlyForm && (
            <div className="flex justify-end gap-3 px-6 pb-6 border-t pt-4">
              {formInfo?.isAdmin && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setPreviewOpen(true)}
                  disabled={sortedBatchItems.length === 0}
                >
                  <Eye className="mr-1 h-4 w-4" /> Preview
                </Button>
              )}
              <Button
                type="button"
                onClick={() => setConfirmSubmitOpen(true)}
                disabled={batchSubmitting || sortedBatchItems.length === 0}
              >
                {batchSubmitting ? (
                  <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                ) : (
                  <Send className="mr-1 h-4 w-4" />
                )}
                Submit Request
              </Button>
            </div>
          )}
        </Card>
      )}

      <ConfirmSubmitDialog
        open={confirmSubmitOpen}
        title="Submit this FTI request?"
        description="The request is sent to your approver. You can still edit it until it is approved. Check the details below first."
        summary={[
          { label: "FTI control no.", value: formData.ftiRef || "Assigned on submit" },
          { label: "Itinerary rows", value: String(sortedBatchItems.length) },
          { label: "Grand total", value: formatCurrency(batchGrandTotal) },
        ]}
        confirmLabel="Submit FTI request"
        onConfirm={async () => {
          await handleSubmitRequest();
          setConfirmSubmitOpen(false);
        }}
        onClose={() => setConfirmSubmitOpen(false)}
      />

      {/* Hidden printable document for direct PDF generation */}
      <div
        style={{
          position: "fixed",
          left: "-10000px",
          top: 0,
          zIndex: -1,
          pointerEvents: "none",
        }}
      >
        <FTIPrintDocument
          batchItems={sortedBatchItems}
          ftiRef={formData.ftiRef}
          technician={formData.technician}
          fullName={currentUserFullName}
          kmPerLiter={kmPerLiter}
          id="fti-print-content"
        />
      </div>

      {/* Preview Modal */}
      <FTIPreviewModal
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        batchItems={sortedBatchItems}
        ftiRef={formData.ftiRef}
        technician={formData.technician}
        fullName={currentUserFullName}
        kmPerLiter={kmPerLiter}
        onDownloadPdf={handleDownloadPdf}
        downloadingPdf={downloadingPdf}
        onDownloadImage={handleDownloadImage}
        downloadingImage={downloadingImage}
        onShareImage={handleShareImage}
        sharingImage={sharingImage}
      />

      <LocationPickerDialog
        open={locationPickerOpen}
        onOpenChange={setLocationPickerOpen}
        onSaved={handleLocationSaved}
      />
    </div>
  );
}
