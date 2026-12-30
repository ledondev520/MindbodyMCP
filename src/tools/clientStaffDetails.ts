import type { ClientRelationship, ClientWithSuspensionInfo } from '../types/mindbody.js';

export interface ClientStaffDetails {
  notes?: string;
  yellowAlert?: string;
  redAlert?: string;
  clientRelationships: Array<{
    relatedClientId?: string;
    relatedUniqueId?: number;
    relationshipName?: string;
    relationship?: {
      id?: number;
      relationshipName1?: string;
      relationshipName2?: string;
    };
  }>;
}

function toRelationship(row: ClientRelationship): ClientStaffDetails['clientRelationships'][number] {
  return {
    relatedClientId: row.RelatedClientId,
    relatedUniqueId: row.RelatedUniqueId,
    relationshipName: row.RelationshipName,
    relationship: row.Relationship ? {
      id: row.Relationship.Id,
      relationshipName1: row.Relationship.RelationshipName1,
      relationshipName2: row.Relationship.RelationshipName2,
    } : undefined,
  };
}

export function toClientStaffDetails(record: ClientWithSuspensionInfo): ClientStaffDetails {
  return {
    notes: record.Notes ?? undefined,
    yellowAlert: record.YellowAlert ?? undefined,
    redAlert: record.RedAlert ?? undefined,
    clientRelationships: (record.ClientRelationships ?? []).map(toRelationship),
  };
}
