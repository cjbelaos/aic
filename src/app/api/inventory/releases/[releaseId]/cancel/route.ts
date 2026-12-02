import { inventoryRoute } from "@/lib/inventory/http";
import { cancelRelease } from "@/lib/inventory/releaseService";

type Context = { params: Promise<{ releaseId: string }> };

export async function POST(_request: Request, { params }: Context) {
  const { releaseId } = await params;
  return inventoryRoute(async ({ actor }) => cancelRelease(releaseId, actor));
}
