import { NextRequest, NextResponse } from 'next/server'
import { MAX_MESH_COORD, queryMeshData, type MeshViewport } from '@/lib/db/mesh-query'

// GET /api/mesh?x=&y=&radius= — public viewport-bounded fetch of concepts/edges/positions
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url)
  const xRaw = searchParams.get('x')
  const yRaw = searchParams.get('y')
  const radiusRaw = searchParams.get('radius')

  let viewport: MeshViewport | null = null
  if (xRaw !== null || yRaw !== null || radiusRaw !== null) {
    if (
      xRaw === null ||
      yRaw === null ||
      radiusRaw === null ||
      xRaw.trim() === '' ||
      yRaw.trim() === '' ||
      radiusRaw.trim() === ''
    ) {
      return NextResponse.json(
        { error: 'x, y, and radius must all be provided together', code: 'INVALID_INPUT' },
        { status: 400 },
      )
    }
    const x = Number(xRaw)
    const y = Number(yRaw)
    const radius = Number(radiusRaw)
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(radius) ||
      Math.abs(x) > MAX_MESH_COORD ||
      Math.abs(y) > MAX_MESH_COORD ||
      radius <= 0
    ) {
      return NextResponse.json(
        {
          error: `x and y must be within ±${MAX_MESH_COORD} and radius must be > 0`,
          code: 'INVALID_INPUT',
        },
        { status: 400 },
      )
    }
    viewport = { x, y, radius }
  }

  try {
    const data = await queryMeshData(viewport)
    return NextResponse.json(data)
  } catch (error) {
    console.error('GET /api/mesh error:', error)
    return NextResponse.json({ error: 'Failed to load mesh data' }, { status: 500 })
  }
}
