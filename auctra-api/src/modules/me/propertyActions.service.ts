import type { FastifyInstance } from 'fastify'
import type { PropertyActionIdsOut } from '../../interfaces/propertyActions.interface'

const MAX_IDS_LIMIT = 500

export async function getPropertyActionIds(
    fastify: FastifyInstance,
    userId: string

): Promise<PropertyActionIdsOut>{
    const db=fastify.prismaReplica

    const rows=await db.userPropertySelection.findMany({
        where: {
            userId,
            selectionType:'WATCHLIST',
            property:{
                status:'ACTIVE'
            }
        },
        orderBy:{addedAt:'desc'},
        take:MAX_IDS_LIMIT,
        select:{
            property:{
                select: {
                    publicId:true
                }
            }
        }
    })

    return {
        watchlistPropertyIds:rows.map((row)=>row.property.publicId)
    }
}