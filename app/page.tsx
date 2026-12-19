import { MeshCanvas } from '@/components/canvas/MeshCanvas'
import { ConceptModal } from '@/components/concept/ConceptModal'
import { SerendipityBanner } from '@/components/serendipity/SerendipityBanner'
import { UserMenu } from '@/components/auth/UserMenu'
import { queryMeshData } from '@/lib/db/mesh-query'
import type { MeshData } from '@/types/concept'

export const dynamic = 'force-dynamic'

async function getMeshData(): Promise<MeshData> {
  try {
    return await queryMeshData()
  } catch (error) {
    console.error('SSR getMeshData error:', error)
    // Return empty mesh if DB isn't ready yet
    return { concepts: [], edges: [], positions: [] }
  }
}

export default async function Home() {
  const meshData = await getMeshData()

  return (
    <main style={{ width: '100vw', height: '100vh', overflow: 'hidden', background: '#0a0f1e' }}>
      <div className="absolute top-4 right-4 z-50">
        <UserMenu />
      </div>
      <MeshCanvas initialData={meshData} />
      <ConceptModal />
      <SerendipityBanner />
    </main>
  )
}
