import React from 'react';
import type { RoutingProfile } from '../../../../../config/schemas/modelRoutingConfig';
import type { AvailableModelMetadata } from '../../../../../providers/providerFactory';
import { RoleDefinitionMeta, RoleRoutingRow } from './RoleRoutingRow';

export const ROUTING_ROLES: RoleDefinitionMeta[] = [
  {
    id: 'planner',
    label: 'Planner',
    description: 'Translates stakeholder requests into structured specs and acceptance criteria.',
  },
  {
    id: 'architect',
    label: 'Architect',
    description: 'Designs metadata topology, dependency DAGs, and work packages.',
  },
  {
    id: 'developer',
    label: 'Developer',
    description: 'Implements Apex, LWC, Flows, and Salesforce metadata packages.',
    supportsEscalation: false,
  },
  {
    id: 'tester',
    label: 'Tester',
    description: 'Authors unit/Jest tests and validates Salesforce deployment gates.',
    supportsEscalation: false,
  },
  {
    id: 'reviewer',
    label: 'Reviewer',
    description: 'Audits diffs, security, bulkification, and static-analysis findings.',
  },
];

interface RoleRoutingTableProps {
  profile: RoutingProfile;
  availableModels: AvailableModelMetadata[];
  onUpdateProfile: (updater: (prev: RoutingProfile) => RoutingProfile) => void;
}

export const RoleRoutingTable: React.FC<RoleRoutingTableProps> = ({
  profile,
  availableModels,
  onUpdateProfile,
}) => {
  const defaultEscalation =
    profile.escalationChain?.[profile.escalationChain.length - 1] ||
    profile.tierModels.reasoning ||
    profile.globalDefault;

  return (
    <section className="card routing-table-card" data-testid="role-routing-table">
      <div className="routing-section-head">
        <div>
          <h3>Role Model Routing</h3>
          <p className="muted-caption">
            Configure primary and escalation models per agent role. Changes update the live simulator immediately.
          </p>
        </div>
      </div>

      <div className="routing-table-wrap">
        <table className="routing-table">
          <thead>
            <tr>
              <th>Agent Role</th>
              <th>Primary Model</th>
              <th>Escalation Model</th>
              <th>Resolution Path</th>
              <th>Overrides</th>
            </tr>
          </thead>
          <tbody>
            {ROUTING_ROLES.map((roleMeta) => {
              const primaryModel = profile.roleDefaults[roleMeta.id] || profile.globalDefault;
              const roleEscChain = profile.roleEscalationChains[roleMeta.id];
              const escalationModel =
                roleEscChain && roleEscChain.length > 0
                  ? roleEscChain[roleEscChain.length - 1]
                  : defaultEscalation;
              const customFallbackChain = profile.fallbackChains[primaryModel] ?? [];
              const roleRuleId = `role-token-${roleMeta.id}`;
              const roleRule = profile.contextRules.find((r) => r.id === roleRuleId);

              return (
                <RoleRoutingRow
                  key={roleMeta.id}
                  roleMeta={roleMeta}
                  primaryModel={primaryModel}
                  escalationModel={escalationModel}
                  globalFallback={profile.globalDefault}
                  customFallbackChain={customFallbackChain}
                  tokenThreshold={roleRule?.when.minInputTokens}
                  tokenTargetModel={roleRule?.targetModel}
                  availableModels={availableModels}
                  onChangePrimary={(modelId) =>
                    onUpdateProfile((prev) => ({
                      ...prev,
                      roleDefaults: {
                        ...prev.roleDefaults,
                        [roleMeta.id]: modelId,
                        ...(roleMeta.id === 'planner' ? { 'business-developer': modelId } : {}),
                      },
                    }))
                  }
                  onChangeEscalation={(modelId) =>
                    onUpdateProfile((prev) => ({
                      ...prev,
                      roleEscalationChains: {
                        ...prev.roleEscalationChains,
                        [roleMeta.id]: [primaryModel, modelId],
                      },
                    }))
                  }
                  onChangeFallbackChain={(chain) =>
                    onUpdateProfile((prev) => {
                      const nextFallbacks = { ...prev.fallbackChains };
                      if (chain.length === 0) {
                        delete nextFallbacks[primaryModel];
                      } else {
                        nextFallbacks[primaryModel] = chain;
                      }
                      return { ...prev, fallbackChains: nextFallbacks };
                    })
                  }
                  onChangeTokenRule={(minInputTokens, targetModel) =>
                    onUpdateProfile((prev) => {
                      const filtered = prev.contextRules.filter((r) => r.id !== roleRuleId);
                      if (minInputTokens !== undefined && targetModel) {
                        filtered.unshift({
                          id: roleRuleId,
                          description: `Token threshold escalation for ${roleMeta.id}`,
                          when: {
                            roles: [roleMeta.id],
                            minInputTokens,
                          },
                          targetModel,
                        });
                      }
                      return { ...prev, contextRules: filtered };
                    })
                  }
                />
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
};
