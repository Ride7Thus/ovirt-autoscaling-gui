class AutoScalingAPIClient {
    constructor(baseUrl) {
        this.baseUrl = baseUrl;
    }
    
    async fetchAutoscalingGroups() {
        const response = await fetch(`${this.baseUrl}/autoscaling_groups`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return await response.json();
    }
    
    async fetchGroupRules(groupId) {
        const response = await fetch(`${this.baseUrl}/autoscaling_groups/${groupId}/scaling_rules`);
        if (!response.ok) return [];
        return await response.json();
    }
    
    async fetchInstances() {
        const response = await fetch(`${this.baseUrl}/instances`);
        if (!response.ok) return [];
        return await response.json();
    }
}
